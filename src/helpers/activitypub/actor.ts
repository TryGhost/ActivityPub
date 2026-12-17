import { type Actor, PropertyValue } from '@fedify/vocab';

import type { AccountService } from '@/account/account.service';
import { getAccountHandle } from '@/account/utils';
import { HANDLE_REGEX } from '@/constants';
import { embeddedOnlyGetterOptions } from '@/helpers/fedify';
import type { Site } from '@/site/site.service';

interface Attachment {
    name: string;
    value: string;
}

export async function getAttachments(
    actor: Actor,
    options?: {
        sanitizeValue?: (content: string) => string;
    },
): Promise<Attachment[]> {
    const attachments: Attachment[] = [];

    for await (const attachment of actor.getAttachments(
        embeddedOnlyGetterOptions,
    )) {
        if (!(attachment instanceof PropertyValue)) {
            continue;
        }

        const name = attachment.name?.toString() || '';
        let value = attachment.value?.toString() || '';

        if (options?.sanitizeValue) {
            value = options.sanitizeValue(value);
        }

        attachments.push({ name, value });
    }

    return attachments;
}

export function getHandle(actor: Actor): string {
    return getAccountHandle(
        actor.id?.host,
        actor.preferredUsername?.toString(),
    );
}

export async function isFollowedByDefaultSiteAccount(
    actor: Actor,
    site: Site,
    accountService: AccountService,
) {
    const followeeAccount = await accountService.getAccountByApId(
        actor.id?.toString() || '',
    );

    if (!followeeAccount) {
        return false;
    }

    const siteDefaultAccount =
        await accountService.getDefaultAccountForSite(site);

    if (!siteDefaultAccount) {
        throw new Error(`Default account not found for site: ${site.id}`);
    }

    return await accountService.checkIfAccountIsFollowing(
        siteDefaultAccount.id,
        followeeAccount.id,
    );
}

export function isHandle(handle: string): boolean {
    return new RegExp(`^${HANDLE_REGEX.source}$`).test(handle);
}
