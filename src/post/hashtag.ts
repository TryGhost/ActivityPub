/**
 * Helpers for ActivityStreams `Hashtag` tags.
 *
 * Hashtag names follow the conventions used across the Fediverse (Mastodon,
 * Pleroma, Misskey): word characters only, with at least one letter. Names are
 * matched case-insensitively, so they are normalized before being stored or
 * looked up.
 */

import anyAscii from 'any-ascii';

/**
 * Maximum length of a hashtag name, in code points. Fits in the
 * `hashtags.name` column, which holds 100 characters.
 */
const MAX_HASHTAG_LENGTH = 100;

/**
 * Maximum number of distinct hashtags kept for a post. Remote servers can
 * send any number of tags, and a handful is enough to list a post.
 */
export const MAX_HASHTAGS_PER_POST = 30;

const HASHTAG_NAME_REGEX = /^[\p{L}\p{M}\p{N}_]+$/u;
const HASHTAG_LETTER_REGEX = /\p{L}/u;

/**
 * Normalize a hashtag name for storage and lookups.
 *
 * Strips a leading `#`, applies Unicode NFKC normalization and lowercases the
 * name. Returns `null` if the result is not a valid hashtag name.
 *
 * @param name Hashtag name, with or without a leading `#`
 */
export function normalizeHashtag(name: string): string | null {
    const normalized = name.replace(/^#/, '').normalize('NFKC').toLowerCase();

    if (!isValidHashtagName(normalized)) {
        return null;
    }

    return normalized;
}

/**
 * Normalize the start of a hashtag name, e.g. a search query, like
 * `normalizeHashtag`. Unlike a full name it needn't contain a letter, as
 * `2026` can start `2026news`. Returns `null` if no hashtag name can start
 * with it.
 *
 * @param prefix Start of a hashtag name, with or without a leading `#`
 */
export function normalizeHashtagPrefix(prefix: string): string | null {
    const normalized = prefix.replace(/^#/, '').normalize('NFKC').toLowerCase();

    if (
        [...normalized].length > MAX_HASHTAG_LENGTH ||
        !HASHTAG_NAME_REGEX.test(normalized)
    ) {
        return null;
    }

    return normalized;
}

/**
 * Normalize and deduplicate a list of hashtag names, dropping invalid ones.
 *
 * @param names Hashtag names, with or without a leading `#`
 */
export function normalizeHashtags(names: string[]): string[] {
    const normalized = new Set<string>();

    for (const name of names) {
        const hashtag = normalizeHashtag(name);

        if (hashtag !== null) {
            normalized.add(hashtag);
        }
    }

    return [...normalized];
}

/**
 * Domain of tags.pub, the global hashtag server of the Social Web Foundation
 */
export const TAGS_PUB_DOMAIN = 'tags.pub';

/**
 * Get the domain of the hashtag pages that hashtags are linked to, from the
 * value of the `HASHTAG_PAGE_DOMAIN` environment variable. Hashtags link to
 * tags.pub if it is not set, and to no page if it is empty.
 *
 * @param value Value of the environment variable, `undefined` if not set
 * @returns Domain of the hashtag pages, or `null` for no hashtag pages
 */
export function getHashtagPageDomain(value: string | undefined): string | null {
    if (value === undefined) {
        return TAGS_PUB_DOMAIN;
    }

    return value.trim() || null;
}

/**
 * Get the URL of the page for a hashtag on a hashtag server, which shows the
 * public posts with the hashtag from across the Fediverse.
 *
 * tags.pub files posts under the hashtag folded into lowercase ASCII letters
 * and digits (`#Café_Culture` under `cafeculture`), so the name is folded the
 * same way. Returns null if nothing is left after folding, or if there is no
 * hashtag server.
 *
 * @param name Hashtag name, without a leading `#`
 * @param domain Domain of the hashtag server, or `null` for none
 */
export function getHashtagPageUrl(
    name: string,
    domain: string | null,
): URL | null {
    if (domain === null) {
        return null;
    }

    const folded = anyAscii(name.normalize('NFKC'))
        .toLowerCase()
        .replace(/[^a-z0-9]/g, '');

    if (folded === '') {
        return null;
    }

    return new URL(`https://${domain}/profile/${folded}`);
}

/**
 * Get the handle of the account that boosts a hashtag's posts on a hashtag
 * service like tags.pub, which has one account per hashtag (`@foo@tags.pub`
 * for `#foo`). The import reads that account's outbox to find the posts from
 * across the network.
 *
 * tags.pub folds hashtags into ASCII letters and digits (`#Café_Culture`
 * becomes `@cafeculture@tags.pub`), so a hashtag with other characters gets
 * no handle rather than one for a broader set of hashtags.
 *
 * @param name Normalized hashtag name, without a leading `#`
 * @param serviceDomain Domain of the hashtag service, e.g. `tags.pub`
 */
export function getHashtagServiceHandle(
    name: string,
    serviceDomain: string,
): string | null {
    if (!/^[a-z0-9]+$/.test(name)) {
        return null;
    }

    return `@${name}@${serviceDomain}`;
}

function isValidHashtagName(name: string): boolean {
    return (
        [...name].length <= MAX_HASHTAG_LENGTH &&
        HASHTAG_NAME_REGEX.test(name) &&
        HASHTAG_LETTER_REGEX.test(name)
    );
}
