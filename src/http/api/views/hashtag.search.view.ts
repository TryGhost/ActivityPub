import type { Knex } from 'knex';

import { normalizeHashtagPrefix } from '@/post/hashtag';

const SEARCH_RESULT_LIMIT = 10;

export interface HashtagSearchResult {
    /**
     * Normalized name of the hashtag, without the leading `#`
     */
    name: string;
}

export class HashtagSearchView {
    constructor(private readonly db: Knex) {}

    /**
     * Search for hashtags starting with the query. An exact match is returned
     * first.
     *
     * @param query Search query, with or without a leading `#`
     */
    async search(query: string): Promise<HashtagSearchResult[]> {
        const hashtag = normalizeHashtagPrefix(query.trim());

        if (hashtag === null) {
            return [];
        }

        // Escape LIKE wildcards - `_` is valid in hashtag names. The escape
        // character is set explicitly, as the default one depends on the
        // server's SQL mode
        const prefix = hashtag.replace(/[!%_]/g, '!$&');

        // The column collation ignores accents, so `cafe` and `café` tie when
        // sorting by name. The exact match is looked up through the unique
        // hash of the name instead, so that it can come first without sorting
        // the whole range of names with the prefix.
        const exactMatch: HashtagSearchResult | undefined = await this.db(
            'hashtags',
        )
            .select('name')
            .whereRaw('name_hash = UNHEX(SHA2(?, 256))', [hashtag])
            .first();

        const matches: HashtagSearchResult[] = await this.db('hashtags')
            .select('name')
            .whereRaw("name LIKE ? ESCAPE '!'", [`${prefix}%`])
            .orderBy('name', 'asc')
            .limit(SEARCH_RESULT_LIMIT);

        if (!exactMatch) {
            return matches;
        }

        return [
            exactMatch,
            ...matches.filter((match) => match.name !== exactMatch.name),
        ].slice(0, SEARCH_RESULT_LIMIT);
    }
}
