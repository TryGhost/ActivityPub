import type { Knex } from 'knex';

import { getAccountHandle, getStoredAccountHandleHost } from '@/account/utils';
import { normalizePlainText, sanitizeHtmlForInline } from '@/helpers/html';
import type { QuotedPostDTO } from '@/http/api/types';
import { domainBlockMatchesAccount } from '@/moderation/domain-blocks';
import type { PostType } from '@/post/post.entity';

interface QuotedPostRow {
    post_id: number;
    post_ap_id: string;
    post_type: PostType;
    post_title: string | null;
    post_excerpt: string | null;
    post_summary: string | null;
    post_sensitive: number;
    post_content_warning: string | null;
    post_content: string | null;
    post_url: string;
    post_image_url: string | null;
    post_published_at: Date;
    post_attachments:
        | {
              type: string | null;
              mediaType: string | null;
              name: string | null;
              url: string;
          }[]
        | null;
    author_id: number;
    author_ap_id: string;
    author_name: string | null;
    author_username: string;
    author_url: string | null;
    author_webfinger_host: string | null;
    author_avatar_url: string | null;
    author_followed_by_viewer: number;
}

/**
 * Loads the posts embedded in quote posts. Callers select `posts.quote` for
 * the page they render and pass the IDs here in one batch.
 */
export class QuotedPostView {
    constructor(private readonly db: Knex) {}

    /**
     * Returns the quoted posts keyed by post ID. Deleted posts and posts by
     * accounts or domains the viewer blocked are left out, so the quote
     * renders as a plain post.
     */
    async getByIds(
        postIds: (number | null)[],
        viewerAccountId: number,
    ): Promise<Map<number, QuotedPostDTO>> {
        const ids = [
            ...new Set(postIds.filter((id): id is number => id !== null)),
        ];
        if (ids.length === 0) {
            return new Map();
        }

        const rows: QuotedPostRow[] = await this.db('posts')
            .select(
                'posts.id as post_id',
                'posts.ap_id as post_ap_id',
                'posts.type as post_type',
                'posts.title as post_title',
                'posts.excerpt as post_excerpt',
                'posts.summary as post_summary',
                'posts.sensitive as post_sensitive',
                'posts.content_warning as post_content_warning',
                'posts.content as post_content',
                'posts.url as post_url',
                'posts.image_url as post_image_url',
                'posts.published_at as post_published_at',
                'posts.attachments as post_attachments',
                'author_account.id as author_id',
                'author_account.ap_id as author_ap_id',
                'author_account.name as author_name',
                'author_account.username as author_username',
                'author_account.url as author_url',
                'author_account.webfinger_host as author_webfinger_host',
                'author_account.avatar_url as author_avatar_url',
                this.db.raw(`
                    CASE
                        WHEN follows_author.following_id IS NOT NULL THEN 1
                        ELSE 0
                    END AS author_followed_by_viewer
                `),
            )
            .innerJoin(
                'accounts as author_account',
                'author_account.id',
                'posts.author_id',
            )
            .leftJoin('follows as follows_author', function () {
                this.on(
                    'follows_author.following_id',
                    'author_account.id',
                ).andOnVal(
                    'follows_author.follower_id',
                    '=',
                    viewerAccountId.toString(),
                );
            })
            .leftJoin('blocks', function () {
                this.on('blocks.blocked_id', 'posts.author_id').andOnVal(
                    'blocks.blocker_id',
                    '=',
                    viewerAccountId.toString(),
                );
            })
            .leftJoin('domain_blocks', (join) => {
                join.on(
                    domainBlockMatchesAccount(this.db, 'author_account'),
                ).andOnVal(
                    'domain_blocks.blocker_id',
                    '=',
                    viewerAccountId.toString(),
                );
            })
            .whereIn('posts.id', ids)
            .whereNull('posts.deleted_at')
            .whereNull('blocks.id')
            .whereNull('domain_blocks.id');

        return new Map(
            rows.map((row) => [row.post_id, this.mapToQuotedPostDTO(row)]),
        );
    }

    private mapToQuotedPostDTO(row: QuotedPostRow): QuotedPostDTO {
        return {
            id: row.post_ap_id,
            type: row.post_type,
            title: normalizePlainText(row.post_title ?? ''),
            excerpt: row.post_excerpt ?? '',
            summary: row.post_summary ?? null,
            sensitive: Boolean(row.post_sensitive),
            contentWarning: row.post_content_warning ?? null,
            content: sanitizeHtmlForInline(row.post_content ?? ''),
            url: row.post_url,
            featureImageUrl: row.post_image_url ?? null,
            publishedAt: row.post_published_at,
            attachments: (row.post_attachments ?? []).map((attachment) => ({
                type: attachment.type ?? '',
                mediaType: attachment.mediaType ?? '',
                name: attachment.name ?? '',
                url: attachment.url,
            })),
            author: {
                id: row.author_id.toString(),
                handle: getAccountHandle(
                    getStoredAccountHandleHost({
                        webfingerHost: row.author_webfinger_host,
                        url: row.author_url,
                        apId: row.author_ap_id,
                    }),
                    row.author_username,
                ),
                name: row.author_name ?? '',
                url: row.author_url ?? '',
                avatarUrl: row.author_avatar_url ?? '',
                followedByMe: row.author_followed_by_viewer === 1,
            },
        };
    }
}
