import { isIP } from 'node:net';

import { type Actor, PropertyValue } from '@fedify/vocab';

import type { Account } from '@/account/account.entity';
import type { ExternalAccountData } from '@/account/types';
import { parseHttpURL, parseURL } from '@/core/url';
import { embeddedOnlyGetterOptions } from '@/helpers/fedify';
import { sanitizeProfileHtml } from '@/helpers/html';

interface PublicKey {
    id: string;
    owner: string;
    publicKeyPem: string;
}

const MAX_CUSTOM_FIELDS = 20;
const MAX_CUSTOM_FIELD_NAME_LENGTH = 255;
const MAX_CUSTOM_FIELD_VALUE_LENGTH = 2048;

/**
 * Reduce custom fields to what a profile is allowed to display: a bounded
 * number of fields, each with a bounded name and a value restricted to
 * profile-safe HTML. Fields that exceed a limit are dropped rather than
 * truncated, as truncating HTML can leave it malformed
 *
 * @param customFields Custom fields as received or stored
 */
export function sanitizeCustomFields(
    customFields: Record<string, string> | null | undefined,
): Record<string, string> {
    const sanitized: Record<string, string> = {};

    for (const [name, value] of Object.entries(customFields ?? {})) {
        if (Object.keys(sanitized).length >= MAX_CUSTOM_FIELDS) {
            break;
        }

        if (
            typeof value !== 'string' ||
            name.length > MAX_CUSTOM_FIELD_NAME_LENGTH ||
            value.length > MAX_CUSTOM_FIELD_VALUE_LENGTH
        ) {
            continue;
        }

        const sanitizedValue = sanitizeProfileHtml(value);

        if (name && sanitizedValue) {
            sanitized[name] = sanitizedValue;
        }
    }

    return sanitized;
}

/**
 * Map a Fedify Actor to an external account data object
 *
 * @param actor Actor
 */
export async function mapActorToExternalAccountData(
    actor: Actor,
): Promise<ExternalAccountData> {
    const receivedCustomFields: Record<string, string> = {};

    for await (const attachment of actor.getAttachments(
        embeddedOnlyGetterOptions,
    )) {
        if (!(attachment instanceof PropertyValue)) {
            continue;
        }

        const name = attachment.name?.toString() || '';
        const value = attachment.value?.toString() || '';

        if (name && value) {
            receivedCustomFields[name] = value;
        }
    }

    const customFields = sanitizeCustomFields(receivedCustomFields);

    let apPublicKey: PublicKey | null = null;

    const publicKey = await actor.getPublicKey();

    if (publicKey) {
        const jsonLd = (await publicKey.toJsonLd({
            format: 'compact',
        })) as Partial<PublicKey>;

        if (typeof jsonLd === 'object' && jsonLd !== null) {
            apPublicKey = {
                id: jsonLd.id ?? '',
                owner: jsonLd.owner ?? '',
                publicKeyPem: jsonLd.publicKeyPem ?? '',
            };
        }
    }

    return {
        username: actor.preferredUsername?.toString() ?? '',
        name: actor.name?.toString() ?? null,
        bio: actor.summary
            ? sanitizeProfileHtml(actor.summary.toString())
            : null,
        avatar_url:
            parseHttpURL((await actor.getIcon())?.url?.toString())?.href ??
            null,
        banner_image_url:
            parseHttpURL((await actor.getImage())?.url?.toString())?.href ??
            null,
        url: parseHttpURL(actor.url?.toString())?.href ?? null,
        custom_fields:
            Object.keys(customFields).length > 0 ? customFields : null,
        ap_id: actor.id?.href ?? '',
        ap_inbox_url: actor.inboxId?.href ?? '',
        ap_shared_inbox_url: actor.endpoints?.sharedInbox?.href ?? null,
        ap_outbox_url: actor.outboxId?.href ?? '',
        ap_following_url: actor.followingId?.href ?? '',
        ap_followers_url: actor.followersId?.href ?? '',
        ap_liked_url: actor.likedId?.href ?? '',
        ap_public_key: apPublicKey ? JSON.stringify(apPublicKey) : '',
    };
}

// U+3164 and similar fillers are letters that render as blank space, so
// Default_Ignorable_Code_Point is listed as well
const NON_USERNAME_CHARACTERS =
    /[^\p{L}\p{M}\p{N}_.~-]|\p{Default_Ignorable_Code_Point}/gu;

/**
 * Compute the handle for an account from the provided host and username
 *
 * Characters that can't be part of a username are shown as `_`
 *
 * @param host Host of the site the account belongs to
 * @param username Username of the account
 */
export function getAccountHandle(host?: string, username?: string) {
    // Some views pass `preferredUsername` from JSON-LD, which may not be a string
    const displayUsername = String(username || '').replace(
        NON_USERNAME_CHARACTERS,
        '_',
    );

    return `@${displayUsername || 'unknown'}@${host?.replace(/^www\./, '') || 'unknown'}`;
}

export function getAccountHandleHost(
    account: Pick<Account, 'apId' | 'webfingerHost'>,
) {
    return account.webfingerHost || account.apId.host;
}

/**
 * Compute the handle host for an account read straight from the database:
 * its WebFinger host if it has one, else the host of its profile URL, else
 * the host of its ActivityPub ID
 *
 * The profile URL is optional for actors: relays, for example, have none, and
 * without the final fallback their handle comes out as `@username@unknown`
 *
 * @param account Columns of the account row
 */
export function getStoredAccountHandleHost(account: {
    webfingerHost: string | null;
    url: string | null;
    apId: string | null;
}) {
    return (
        account.webfingerHost ||
        parseURL(account.url)?.host ||
        parseURL(account.apId)?.host ||
        ''
    );
}

export function normalizeWebfingerHost(input: string): string | null {
    const host = input
        .trim()
        .toLowerCase()
        .replace(/^www\./, '');

    if (!host) {
        return null;
    }

    if (
        host.includes('://') ||
        host.includes('/') ||
        host.includes('?') ||
        host.includes('#') ||
        host.includes(':') ||
        host === 'localhost' ||
        isIP(host)
    ) {
        return null;
    }

    const labels = host.split('.');
    if (labels.length < 2) {
        return null;
    }

    if (
        labels.some(
            (label) =>
                label.length === 0 ||
                label.length > 63 ||
                label.startsWith('-') ||
                label.endsWith('-') ||
                !/^[a-z0-9-]+$/.test(label),
        )
    ) {
        return null;
    }

    const tld = labels[labels.length - 1];
    if (!/[a-z]/.test(tld)) {
        return null;
    }

    return host;
}
