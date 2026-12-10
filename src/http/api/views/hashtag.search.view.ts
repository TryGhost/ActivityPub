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
     * first. Hashtags without a post that is still listed under them, like
     * those whose posts were deleted, are left out.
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
            .whereExists(this.getListedPostsQuery())
            .first();

        const matches: HashtagSearchResult[] = await this.db('hashtags')
            .select('name')
            .whereRaw("name LIKE ? ESCAPE '!'", [`${prefix}%`])
            .whereExists(this.getListedPostsQuery())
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

    /**
     * Build a query for the posts listed under a hashtag of the outer query.
     * Only public posts are in `post_hashtags`, and a deleted post is removed
     * from it, so the `deleted_at` check is a safeguard.
     */
    private getListedPostsQuery() {
        return this.db('post_hashtags')
            .select(this.db.raw('1'))
            .innerJoin('posts', 'posts.id', 'post_hashtags.post_id')
            .whereRaw('post_hashtags.hashtag_id = hashtags.id')
            .whereNull('posts.deleted_at');
    }
}
