import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { getLogger } from '@logtape/logtape';
import type { Knex } from 'knex';
import { HTTPError } from 'ky';

import { KnexAccountRepository } from '@/account/account.repository.knex';
import { AccountService } from '@/account/account.service';
import { FedifyContextFactory } from '@/activitypub/fedify-context.factory';
import { AsyncEvents } from '@/core/events';
import { type IGhostService, SiteService } from '@/site/site.service';
import { SiteCreatedEvent } from '@/site/site-created.event';
import { generateTestCryptoKeyPair } from '@/test/crypto-key-pair';
import { createTestDb } from '@/test/db';

vi.mock('@fedify/fedify', async () => {
    // generateCryptoKeyPair is a slow operation so we generate a key pair
    // upfront and re-use it for all tests
    const original = await vi.importActual('@fedify/fedify');

    // @ts-expect-error - generateCryptoKeyPair is not typed
    const keyPair = await original.generateCryptoKeyPair();

    return {
        ...original,
        generateCryptoKeyPair: vi.fn().mockReturnValue(keyPair),
    };
});

describe('SiteService', () => {
    let service: SiteService;
    let accountService: AccountService;
    let ghostService: IGhostService;
    let db: Knex;
    let events: AsyncEvents;

    beforeAll(async () => {
        db = await createTestDb();
    });

    beforeEach(async () => {
        // Clean up the database
        await db.raw('SET FOREIGN_KEY_CHECKS = 0');
        await db('sites').truncate();
        await db('users').truncate();
        await db('accounts').truncate();
        await db('bluesky_integration_account_handles').truncate();
        await db.raw('SET FOREIGN_KEY_CHECKS = 1');

        events = new AsyncEvents();
        const accountRepository = new KnexAccountRepository(db, events);
        const fedifyContextFactory = new FedifyContextFactory();
        accountService = new AccountService(
            db,
            events,
            accountRepository,
            fedifyContextFactory,
            generateTestCryptoKeyPair,
        );
        ghostService = {
            async getSiteSettings(host: string) {
                return {
                    site: {
                        icon: '',
                        title: 'Default Title',
                        description: 'Default Description',
                        cover_image: 'https://testing.com/cover.png',
                        site_uuid: 'e604ed82-188c-4f55-a5ce-9ebfb4184970',
                        url: `https://${host}/`,
                    },
                };
            },
        };
        // Create the service
        service = new SiteService(
            db,
            accountService,
            ghostService,
            getLogger(['test', 'site-service']),
            events,
        );
    });

    it('Can initialise a site multiple times and retrieve it', async () => {
        const existingSite = await service.getSiteByHost('hostname.tld');

        expect(existingSite).toBeNull();

        const createInternalAccount = vi.spyOn(
            accountService,
            'createInternalAccount',
        );

        const emitSpy = vi.spyOn(events, 'emitAsync');

        const site = await service.initialiseSiteForHost('hostname.tld');

        expect(site.host).toBe('hostname.tld');
        expect(site.webhook_secret).toBeDefined();
        expect(site.id).toBeDefined();
        expect(site.ghost_uuid).toBeDefined();

        expect(createInternalAccount.mock.calls).toHaveLength(1);
        expect(emitSpy).toHaveBeenCalledWith(
            SiteCreatedEvent.getName(),
            expect.any(SiteCreatedEvent),
        );
        expect(
            (emitSpy.mock.calls[0][1] as SiteCreatedEvent).getSiteHost(),
        ).toBe(site.host);

        const siteRows = await db('sites').select('*');

        expect(siteRows).toHaveLength(1);

        const siteRow = siteRows[0];

        expect(siteRow.id).toBe(site.id);
        expect(siteRow.webhook_secret).toBe(site.webhook_secret);
        expect(siteRow.host).toBe(site.host);
        expect(siteRow.ghost_uuid).toBe(site.ghost_uuid);

        emitSpy.mockClear();

        const siteTwo = await service.initialiseSiteForHost('hostname.tld');

        expect(siteTwo).toMatchObject(site);
        expect(emitSpy).not.toHaveBeenCalled();

        const siteRowsAfterSecondInit = await db('sites').select('*');

        expect(siteRowsAfterSecondInit).toHaveLength(1);

        const retrievedSite = await service.getSiteByHost('hostname.tld');

        expect(retrievedSite).toMatchObject(site);
    });

    it('Can initialise a site with the `ghost_pro` flag', async () => {
        const site = await service.initialiseSiteForHost('hostname.tld', true);

        expect(site.host).toBe('hostname.tld');
        expect(site.webhook_secret).toBeDefined();
        expect(site.id).toBeDefined();
        expect(site.ghost_uuid).toBeDefined();

        const siteRows = await db('sites').select('*');

        expect(siteRows).toHaveLength(1);

        const siteRow = siteRows[0];

        expect(siteRow.id).toBe(site.id);
        expect(siteRow.webhook_secret).toBe(site.webhook_secret);
        expect(siteRow.host).toBe(site.host);
        expect(siteRow.ghost_pro).toBe(1);
        expect(siteRow.ghost_uuid).toBe(site.ghost_uuid);
    });

    it('Can disable a site', async () => {
        await service.initialiseSiteForHost('hostname.tld');

        const result = await service.disableSiteForHost('hostname.tld');

        expect(result).toBe(true);

        const siteRows = await db('sites').select('*');

        expect(siteRows).toHaveLength(0);
    });

    it('Can disable a site that does not exist', async () => {
        await service.initialiseSiteForHost('hostname.tld');

        const result = await service.disableSiteForHost('hostname.com'); // Different host

        expect(result).toBe(false);

        const siteRows = await db('sites').select('*');

        expect(siteRows).toHaveLength(1);
    });

    it('Throws an error when a site does not have a site_uuid', async () => {
        ghostService.getSiteSettings = vi.fn().mockResolvedValue({
            site: {
                icon: '',
                title: 'Default Title',
                description: 'Default Description',
                cover_image: 'https://testing.com/cover.png',
            },
        });

        await expect(
            service.initialiseSiteForHost('hostname.tld'),
        ).rejects.toThrow('Site hostname.tld has no site_uuid');
    });

    it('Creates account with settings when site exists but account does not', async () => {
        // Manually create site without account
        await db('sites').insert({
            host: 'hostname.tld',
            webhook_secret: 'secret',
            ghost_uuid: 'some-uuid',
        });

        const emitSpy = vi.spyOn(events, 'emitAsync');

        const site = await service.initialiseSiteForHost('hostname.tld');

        // Verify account was created with settings from Ghost
        const account = await db('accounts')
            .join('users', 'accounts.id', 'users.account_id')
            .where('users.site_id', site.id)
            .first();

        expect(account).toBeDefined();
        expect(account.name).toBe('Default Title');
        expect(emitSpy).toHaveBeenCalledWith(
            SiteCreatedEvent.getName(),
            expect.any(SiteCreatedEvent),
        );
        expect(
            (emitSpy.mock.calls[0][1] as SiteCreatedEvent).getSiteHost(),
        ).toBe(site.host);
    });

    it('Handles duplicate ghost_uuid when a site changes domains', async () => {
        const ghostUUID = 'some-ghost-uuid';

        ghostService.getSiteSettings = vi.fn().mockResolvedValue({
            site: {
                icon: 'https://domain-a.tld/icon.png',
                title: 'Site A title',
                description: 'Site A description',
                cover_image: 'https://domain-a.tld/cover.png',
                site_uuid: ghostUUID,
            },
        });

        const siteA = await service.initialiseSiteForHost('domain-a.tld');

        expect(siteA.host).toBe('domain-a.tld');
        expect(siteA.ghost_uuid).toBe(ghostUUID);

        // When domain-b.tld initialises with the same ghost_uuid,
        // the old host (domain-a.tld) no longer claims it
        ghostService.getSiteSettings = vi
            .fn()
            .mockImplementation((host: string) => {
                if (host === 'domain-a.tld') {
                    return Promise.resolve({
                        site: {
                            icon: 'https://domain-a.tld/icon.png',
                            title: 'Site A title',
                            description: 'Site A description',
                            cover_image: 'https://domain-a.tld/cover.png',
                            site_uuid: null,
                        },
                    });
                }
                return Promise.resolve({
                    site: {
                        icon: 'https://domain-b.tld/icon.png',
                        title: 'Site B title',
                        description: 'Site B description',
                        cover_image: 'https://domain-b.tld/cover.png',
                        site_uuid: ghostUUID,
                    },
                });
            });

        const siteB = await service.initialiseSiteForHost('domain-b.tld');

        expect(siteB.host).toBe('domain-b.tld');
        expect(siteB.ghost_uuid).toBe(ghostUUID);

        // Verify both sites exist
        const allSites = await db('sites').select('*').orderBy('id', 'asc');
        expect(allSites).toHaveLength(2);

        // Verify old site has null ghost_uuid
        const oldSite = allSites.find((s) => s.host === 'domain-a.tld');
        expect(oldSite).toBeDefined();
        expect(oldSite?.ghost_uuid).toBeNull();

        // Verify new site has the ghost_uuid
        const newSite = allSites.find((s) => s.host === 'domain-b.tld');
        expect(newSite).toBeDefined();
        expect(newSite?.ghost_uuid).toBe(ghostUUID);
    });

    it('Releases the Bluesky domain handle of the previous host when a site changes domains', async () => {
        const ghostUUID = 'some-ghost-uuid';

        const siteSettings = (host: string, site_uuid: string | null) => ({
            site: {
                icon: '',
                title: 'Title',
                description: 'Description',
                cover_image: '',
                site_uuid,
                url: `https://${host}/`,
            },
        });

        ghostService.getSiteSettings = vi
            .fn()
            .mockResolvedValue(siteSettings('domain-a.tld', ghostUUID));

        const siteA = await service.initialiseSiteForHost('domain-a.tld');
        const accountA = await accountService.getAccountForSite(siteA);

        await db('bluesky_integration_account_handles').insert({
            account_id: accountA.id,
            handle: 'domain-a.tld',
            confirmed: true,
            did: 'did:plc:bridged',
            domain_handle: 'domain-a.tld',
            domain_handle_status: 'active',
        });

        ghostService.getSiteSettings = vi
            .fn()
            .mockImplementation((host: string) =>
                Promise.resolve(
                    host === 'domain-a.tld'
                        ? siteSettings(host, null)
                        : siteSettings(host, ghostUUID),
                ),
            );

        await service.initialiseSiteForHost('domain-b.tld');

        const row = await db('bluesky_integration_account_handles')
            .where('account_id', accountA.id)
            .first();

        expect(row.domain_handle_status).toBe('released');
        expect(row.did).toBe('did:plc:bridged');
    });

    it.each([
        [null, 'released'],
        ['unavailable', 'released'],
        ['claiming', 'released'],
    ])(
        'Changes a %s Bluesky domain handle to %s when a site changes domains',
        async (status, expected) => {
            const ghostUUID = 'some-ghost-uuid';

            const siteSettings = (host: string, site_uuid: string | null) => ({
                site: {
                    icon: '',
                    title: 'Title',
                    description: 'Description',
                    cover_image: '',
                    site_uuid,
                    url: `https://${host}/`,
                },
            });

            ghostService.getSiteSettings = vi
                .fn()
                .mockResolvedValue(siteSettings('domain-a.tld', ghostUUID));

            const siteA = await service.initialiseSiteForHost('domain-a.tld');
            const accountA = await accountService.getAccountForSite(siteA);

            await db('bluesky_integration_account_handles').insert({
                account_id: accountA.id,
                handle: 'index.domain-a.tld.ap.brid.gy',
                confirmed: true,
                did: 'did:plc:bridged',
                domain_handle: status ? 'domain-a.tld' : null,
                domain_handle_status: status,
                domain_handle_automatic: true,
            });

            ghostService.getSiteSettings = vi
                .fn()
                .mockImplementation((host: string) =>
                    Promise.resolve(
                        host === 'domain-a.tld'
                            ? siteSettings(host, null)
                            : siteSettings(host, ghostUUID),
                    ),
                );

            await service.initialiseSiteForHost('domain-b.tld');

            const row = await db('bluesky_integration_account_handles')
                .where('account_id', accountA.id)
                .first();

            expect(row.domain_handle_status).toBe(expected);
            expect(row.domain_handle_automatic).toBe(0);
        },
    );

    it('Rejects ghost_uuid reassignment when the existing host still claims it', async () => {
        const ghostUUID = 'existing-ghost-uuid';

        ghostService.getSiteSettings = vi.fn().mockResolvedValue({
            site: {
                icon: 'https://site-a.tld/icon.png',
                title: 'Site A',
                description: 'Site A description',
                cover_image: 'https://site-a.tld/cover.png',
                site_uuid: ghostUUID,
            },
        });

        const siteA = await service.initialiseSiteForHost('site-a.tld');

        expect(siteA.ghost_uuid).toBe(ghostUUID);

        // A different host tries to register with the same ghost_uuid,
        // but the existing host (site-a.tld) still claims it
        ghostService.getSiteSettings = vi
            .fn()
            .mockImplementation((host: string) => {
                if (host === 'site-a.tld') {
                    return Promise.resolve({
                        site: {
                            icon: 'https://site-a.tld/icon.png',
                            title: 'Site A',
                            description: 'Site A description',
                            cover_image: 'https://site-a.tld/cover.png',
                            site_uuid: ghostUUID,
                        },
                    });
                }
                return Promise.resolve({
                    site: {
                        icon: 'https://site-b.tld/icon.png',
                        title: 'Site B',
                        description: 'Site B description',
                        cover_image: 'https://site-b.tld/cover.png',
                        site_uuid: ghostUUID,
                    },
                });
            });

        await expect(
            service.initialiseSiteForHost('site-b.tld'),
        ).rejects.toThrow('ghost_uuid is still claimed by another host');

        // Verify existing site is untouched
        const siteARow = await db('sites')
            .where({ host: 'site-a.tld' })
            .first();
        expect(siteARow.ghost_uuid).toBe(ghostUUID);

        // Verify new site was not created
        const siteBRow = await db('sites')
            .where({ host: 'site-b.tld' })
            .first();

        expect(siteBRow).toBeUndefined();
    });

    it.each([
        ['upper case', 'F47AC10B-58CC-4372-A567-0E02B2C3D479'],
        ['accented characters', 'f47ác10b-58cc-4372-a567-0e02b2c3d479'],
        ['full-width characters', 'ｆ47ac10b-58cc-4372-a567-0e02b2c3d479'],
    ])(
        'Rejects ghost_uuid reassignment when the existing host still claims it and the new host reports it in %s',
        async (_spelling, reportedUUID) => {
            const ghostUUID = 'f47ac10b-58cc-4372-a567-0e02b2c3d479';

            ghostService.getSiteSettings = vi
                .fn()
                .mockImplementation((host: string) => {
                    return Promise.resolve({
                        site: {
                            icon: `https://${host}/icon.png`,
                            title: 'Site',
                            description: 'Site description',
                            cover_image: `https://${host}/cover.png`,
                            site_uuid:
                                host === 'site-a.tld'
                                    ? ghostUUID
                                    : reportedUUID,
                        },
                    });
                });

            await service.initialiseSiteForHost('site-a.tld');

            await expect(
                service.initialiseSiteForHost('site-b.tld'),
            ).rejects.toThrow('ghost_uuid is still claimed by another host');

            const siteARow = await db('sites')
                .where({ host: 'site-a.tld' })
                .first();
            expect(siteARow.ghost_uuid).toBe(ghostUUID);

            const siteBRow = await db('sites')
                .where({ host: 'site-b.tld' })
                .first();
            expect(siteBRow).toBeUndefined();
        },
    );

    it('Allows ghost_uuid reassignment when the old host is unreachable', async () => {
        const ghostUUID = 'migrating-ghost-uuid';

        ghostService.getSiteSettings = vi.fn().mockResolvedValue({
            site: {
                icon: 'https://old-domain.tld/icon.png',
                title: 'Original site',
                description: 'Original description',
                cover_image: 'https://old-domain.tld/cover.png',
                site_uuid: ghostUUID,
            },
        });

        await service.initialiseSiteForHost('old-domain.tld');

        // Old host is unreachable (domain decommissioned)
        ghostService.getSiteSettings = vi
            .fn()
            .mockImplementation((host: string) => {
                if (host === 'old-domain.tld') {
                    const dnsError = Object.assign(
                        new Error('getaddrinfo ENOTFOUND old-domain.tld'),
                        { code: 'ENOTFOUND' },
                    );

                    return Promise.reject(dnsError);
                }
                return Promise.resolve({
                    site: {
                        icon: 'https://new-domain.tld/icon.png',
                        title: 'Migrated site',
                        description: 'Migrated description',
                        cover_image: 'https://new-domain.tld/cover.png',
                        site_uuid: ghostUUID,
                    },
                });
            });

        const newSite = await service.initialiseSiteForHost('new-domain.tld');

        expect(newSite.ghost_uuid).toBe(ghostUUID);

        // Old site's ghost_uuid should be nullified
        const oldRow = await db('sites')
            .where({ host: 'old-domain.tld' })
            .first();

        expect(oldRow.ghost_uuid).toBeNull();
    });

    it('Allows ghost_uuid reassignment when the old host returns a transient 5xx (fail-open)', async () => {
        const ghostUUID = 'transient-error-uuid';

        ghostService.getSiteSettings = vi.fn().mockResolvedValue({
            site: {
                icon: 'https://site-a.tld/icon.png',
                title: 'Site A',
                description: 'Site A description',
                cover_image: 'https://site-a.tld/cover.png',
                site_uuid: ghostUUID,
            },
        });

        await service.initialiseSiteForHost('site-a.tld');

        // Old host returns a 500 (genuinely unverifiable). Policy is to
        // fail-open: allow reassignment rather than block legitimate
        // domain changes during transient outages.
        const httpError = new HTTPError(
            new Response('', { status: 500 }),
            new Request('https://site-a.tld/ghost/api/admin/site/'),
            {} as never,
        );

        ghostService.getSiteSettings = vi
            .fn()
            .mockImplementation((host: string) => {
                if (host === 'site-a.tld') {
                    return Promise.reject(httpError);
                }
                return Promise.resolve({
                    site: {
                        icon: 'https://site-b.tld/icon.png',
                        title: 'Site B',
                        description: 'Site B description',
                        cover_image: 'https://site-b.tld/cover.png',
                        site_uuid: ghostUUID,
                    },
                });
            });

        const siteB = await service.initialiseSiteForHost('site-b.tld');

        expect(siteB.ghost_uuid).toBe(ghostUUID);

        // Old site's ghost_uuid should be released
        const siteARow = await db('sites')
            .where({ host: 'site-a.tld' })
            .first();
        expect(siteARow.ghost_uuid).toBeNull();
    });

    it('Allows ghost_uuid reassignment when the previous host is an alias of the same install', async () => {
        // A managed-Ghost provider's backend hostname is registered
        // first; the install's canonical URL then moves to the customer's
        // custom domain. Both hostnames still serve the same UUID, but
        // Ghost reports the custom domain as the canonical URL.
        const ghostUUID = 'aliased-ghost-uuid';
        const backendHost = 'pod-a.provider.tld';
        const customDomain = 'custom-domain.tld';

        ghostService.getSiteSettings = vi.fn().mockResolvedValue({
            site: {
                icon: null,
                title: 'Aliased site',
                description: null,
                cover_image: null,
                site_uuid: ghostUUID,
                url: `https://${backendHost}/`,
            },
        });

        await service.initialiseSiteForHost(backendHost);

        // Both hosts now serve the same install, with the custom
        // domain reported as the canonical URL.
        ghostService.getSiteSettings = vi.fn().mockResolvedValue({
            site: {
                icon: null,
                title: 'Aliased site',
                description: null,
                cover_image: null,
                site_uuid: ghostUUID,
                url: `https://${customDomain}/`,
            },
        });

        const customSite = await service.initialiseSiteForHost(customDomain);

        expect(customSite.ghost_uuid).toBe(ghostUUID);

        const backendRow = await db('sites')
            .where({ host: backendHost })
            .first();
        expect(backendRow.ghost_uuid).toBeNull();

        const customRow = await db('sites')
            .where({ host: customDomain })
            .first();
        expect(customRow.ghost_uuid).toBe(ghostUUID);
    });
});
