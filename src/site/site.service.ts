import crypto from 'node:crypto';

import type { Logger } from '@logtape/logtape';
import type { Knex } from 'knex';

import type { AccountService } from '@/account/account.service';
import type { InternalAccountData } from '@/account/types';
import type { AsyncEvents } from '@/core/events';
import type { getSiteSettings, SiteSettings } from '@/helpers/ghost';
import { classifyGhostUuidOwnership } from '@/site/ghost-uuid-ownership';
import { SiteCreatedEvent } from '@/site/site-created.event';
import { SiteDisablingEvent } from '@/site/site-disabling.event';

export type Site = {
    id: number;
    host: string;
    webhook_secret: string;
    ghost_uuid: string | null;
};

export interface IGhostService {
    getSiteSettings: typeof getSiteSettings;
}

export class SiteService {
    constructor(
        private client: Knex,
        private accountService: AccountService,
        private ghostService: IGhostService,
        private logger: Logger,
        private events: AsyncEvents,
    ) {}

    private async createSite(
        host: string,
        ghostUuid: string | null = null,
        isGhostPro: boolean,
    ): Promise<Site> {
        const hostExists = await this.client
            .select('*')
            .from('sites')
            .where({ host })
            .first();

        if (hostExists) {
            throw new Error(`Site already exists for ${host}`);
        }

        let verifiedOwner: { host: string; ghost_uuid: string } | null = null;

        if (ghostUuid !== null) {
            const currentOwner = await this.client('sites')
                .select('host', 'ghost_uuid')
                .where({ ghost_uuid: ghostUuid })
                .first();

            if (currentOwner) {
                // The lookup's collation ignores case, accents and width, so
                // check the stored spelling, not the one the new host reports
                await this.verifyUUIDReleased(
                    currentOwner.host,
                    host,
                    currentOwner.ghost_uuid,
                );

                verifiedOwner = currentOwner;
            }
        }

        const webhook_secret = crypto.randomBytes(32).toString('hex');

        return await this.client.transaction(async (trx) => {
            if (verifiedOwner) {
                await trx('sites')
                    .where({
                        host: verifiedOwner.host,
                        ghost_uuid: verifiedOwner.ghost_uuid,
                    })
                    .update({ ghost_uuid: null });

                // The publication moved to this host, so the previous host's
                // account stops serving its Bluesky DID for its old domain.
                // Every status changes, so a claim already in progress for the
                // old account is dropped too
                await trx('bluesky_integration_account_handles')
                    .whereIn(
                        'account_id',
                        trx('users')
                            .join('sites', 'sites.id', 'users.site_id')
                            .where('sites.host', verifiedOwner.host)
                            .select('users.account_id'),
                    )
                    .update({
                        domain_handle_status: 'released',
                        domain_handle_automatic: false,
                    });
            }

            const [id] = await trx('sites').insert({
                host,
                webhook_secret,
                ghost_pro: isGhostPro,
                ghost_uuid: ghostUuid,
            });

            return {
                id,
                host,
                webhook_secret,
                ghost_uuid: ghostUuid,
            };
        });
    }

    public async getSiteByHost(host: string): Promise<Site | null> {
        const rows = await this.client.select('*').from('sites').where({
            host,
        });

        if (!rows || !rows.length) {
            return null;
        }

        if (rows.length > 1) {
            throw new Error(`More than one row found for site ${host}`);
        }

        return {
            id: rows[0].id,
            host: rows[0].host,
            webhook_secret: rows[0].webhook_secret,
            ghost_uuid: rows[0].ghost_uuid || null,
        };
    }

    public async initialiseSiteForHost(
        host: string,
        isGhostPro = false,
    ): Promise<Site> {
        const existingSite = await this.getSiteByHost(host);

        let site: Site;
        let settings: SiteSettings | undefined;

        if (existingSite === null) {
            settings = await this.getSiteSettings(host);

            site = await this.createSite(
                host,
                settings.site.site_uuid,
                isGhostPro,
            );
        } else {
            site = existingSite;
        }

        const existingAccount =
            (existingSite &&
                (await this.client('accounts')
                    .join('users', 'accounts.id', 'users.account_id')
                    .where('users.site_id', site.id)
                    .first())) ||
            null;

        if (existingAccount === null) {
            settings ??= await this.getSiteSettings(host);

            const internalAccountData: InternalAccountData = {
                username: 'index',
                name: settings.site.title,
                bio: settings.site.description,
                avatar_url: settings.site.icon,
                banner_image_url: settings.site.cover_image,
            };

            await this.accountService.createInternalAccount(
                site,
                internalAccountData,
            );

            await this.events.emitAsync(
                SiteCreatedEvent.getName(),
                new SiteCreatedEvent(site.host),
            );
        }

        return site;
    }

    public async disableSiteForHost(host: string): Promise<boolean> {
        const site = await this.getSiteByHost(host);

        if (!site) {
            return false;
        }

        await this.events.emitAsync(
            SiteDisablingEvent.getName(),
            new SiteDisablingEvent(site.host),
        );

        const deleted = await this.client('sites')
            .where('id', site.id)
            .delete();

        return deleted === 1;
    }

    private async verifyUUIDReleased(
        previousHost: string,
        newHost: string,
        ghostUuid: string,
    ): Promise<void> {
        const result = await classifyGhostUuidOwnership(
            previousHost,
            ghostUuid,
            (host) => this.ghostService.getSiteSettings(host),
        );

        if (result.type === 'still-claims') {
            throw new Error('ghost_uuid is still claimed by another host');
        }

        if (result.type === 'unverifiable') {
            // Fail-open: a transient or ambiguous response from the
            // previous host should not block legitimate domain changes.
            // The trade-off is accepted; see docs/site-registration.md.
            this.logger.warn(
                'Reassigning ghost_uuid despite unverifiable response from previous host {previousHost} (reason: {reason}); transferring to {newHost}',
                {
                    previousHost,
                    newHost,
                    ghostUuid,
                    reason: result.reason,
                },
            );
            return;
        }

        this.logger.info(
            'Previous host {previousHost} has released ghost_uuid (reason: {reason}); transferring to {newHost}',
            {
                previousHost,
                newHost,
                ghostUuid,
                reason: result.reason,
            },
        );
    }

    private async getSiteSettings(host: string): Promise<SiteSettings> {
        const settings = await this.ghostService.getSiteSettings(host);

        if (!settings?.site?.site_uuid) {
            throw new Error(`Site ${host} has no site_uuid`);
        }

        return settings;
    }
}
