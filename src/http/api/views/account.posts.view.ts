import { Activity, CollectionPage, isActor, lookupObject } from '@fedify/vocab';
import type { Knex } from 'knex';

import type { Account } from '@/account/account.entity';
import { getAccountHandle, getStoredAccountHandleHost } from '@/account/utils';
import type { FedifyContextFactory } from '@/activitypub/fedify-context.factory';
import { error, getValue, isError, ok, type Result } from '@/core/result';
import { normalizePlainText, sanitizeHtmlForInline } from '@/helpers/html';
import type { PostDTO, QuotedPostDTO } from '@/http/api/types';
import type { QuotedPostView } from '@/http/api/views/quoted-post.view';
import { ContentPreparer } from '@/post/content';
import {
    classifySummary,
    type Mention,
    OutboxType,
    PostType,
} from '@/post/post.entity';

type GetPostsError =
    | 'invalid-next-parameter'
    | 'error-getting-outbox'
    | 'no-page-found'
    | 'not-an-actor';

type GetPostsFromOutboxError = 'not-internal-account';

// A JSON-LD property with several values is compacted to an array
function firstStringValue(value: unknown): string | null {
    const first = Array.isArray(value)
        ? value.find((item) => typeof item === 'string')
        : value;

    return typeof first === 'string' ? first : null;
}

interface BaseGetProfileDataResultRow {
    post_id: number;
    post_type: PostType;
    post_title: string | null;
    post_excerpt: string | null;
    post_summary: string | null;
    post_sensitive: 0 | 1 | boolean;
    post_content_warning: string | null;
    post_content: string | null;
    post_url: string;
    post_image_url: string | null;
    post_published_at: Date;
    post_like_count: number;
    post_liked_by_current_user: 0 | 1;
    post_reply_count: number;
    post_reading_time_minutes: number;
    post_repost_count: number;
    post_reposted_by_current_user: 0 | 1;
    post_ap_id: string;
    post_quote: number | null;
    post_attachments: {
        type: string | null;
        mediaType: string | null;
        name: string | null;
        url: string;
    }[];
    author_id: number;
    author_name: string | null;
    author_username: string;
    author_url: string | null;
    author_ap_id: string;
    author_webfinger_host: string | null;
    author_avatar_url: string | null;
    author_followed_by_current_user: 0 | 1;
    // Present only when the query joins the parent post
    parent_post_ap_id?: string | null;
    parent_post_type?: PostType | null;
    parent_post_deleted_at?: Date | string | null;
    parent_author_ap_id?: string | null;
    parent_author_name?: string | null;
    parent_author_username?: string | null;
    parent_author_url?: string | null;
    parent_author_webfinger_host?: string | null;
}

/** Normalize AP inReplyTo (string | {id} | object | array) to a URL, else null. */
function normalizeInReplyToId(value: unknown): string | null {
    let candidate: unknown = value;

    if (Array.isArray(candidate)) {
        candidate = candidate[0];
    }

    if (
        candidate !== null &&
        typeof candidate === 'object' &&
        'id' in candidate
    ) {
        candidate = (candidate as { id: unknown }).id;
    }

    if (candidate instanceof URL) {
        return candidate.href;
    }

    if (typeof candidate !== 'string') {
        return null;
    }

    const trimmed = candidate.trim();

    try {
        new URL(trimmed);
    } catch (_err) {
        return null;
    }

    return trimmed;
}

interface GetProfileDataResultRowReposted extends BaseGetProfileDataResultRow {
    reposter_id: number;
    reposter_name: string | null;
    reposter_username: string;
    reposter_url: string | null;
    reposter_ap_id: string;
    reposter_webfinger_host: string | null;
    reposter_avatar_url: string | null;
    reposter_followed_by_current_user: 0 | 1;
}

interface GetProfileDataResultRowWithoutReposted
    extends BaseGetProfileDataResultRow {
    reposter_id: null;
    reposter_name: null;
    reposter_username: null;
    reposter_url: null;
    reposter_ap_id: null;
    reposter_webfinger_host: null;
    reposter_avatar_url: null;
    reposter_followed_by_current_user: 0;
}

type GetProfileDataResultRow =
    | GetProfileDataResultRowReposted
    | GetProfileDataResultRowWithoutReposted;

export interface AccountPosts {
    results: PostDTO[];
    nextCursor: string | null;
}

type AccountFetchError = 'not-an-actor' | 'network-failure' | 'not-found';

export class AccountPostsView {
    constructor(
        private readonly db: Knex,
        private readonly fedifyContextFactory: FedifyContextFactory,
        private readonly quotedPostView: QuotedPostView,
    ) {}

    async getPostsByApId(
        apId: URL,
        account: Account | null,
        currentContextAccount: Account,
        limit: number,
        cursor: string | null,
        onlyReplies = false,
    ): Promise<Result<AccountPosts, GetPostsError>> {
        //If we found the account in our db and it's an internal account, do an internal lookup
        if (account?.isInternal) {
            const result = await this.getPostsFromOutbox(
                account,
                currentContextAccount.id,
                limit,
                cursor,
                onlyReplies,
            );
            if (isError(result)) {
                throw new Error(
                    'Account was not internal, after checking account was internal',
                );
            }

            return result;
        }

        //Otherwise, do a remote lookup to fetch the posts
        return this.getPostsByRemoteLookUp(
            currentContextAccount.id,
            currentContextAccount.apId,
            apId,
            cursor,
            account,
            onlyReplies,
        );
    }

    async getPostsFromOutbox(
        account: Account,
        contextAccountId: number,
        limit: number,
        cursor: string | null,
        onlyReplies = false,
    ): Promise<Result<AccountPosts, GetPostsFromOutboxError>> {
        if (!account.isInternal) {
            return error('not-internal-account');
        }

        const query = this.db('outboxes')
            .select(
                // Post fields
                'posts.id as post_id',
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
                'posts.like_count as post_like_count',
                this.db.raw(`
                    CASE
                        WHEN likes.account_id IS NOT NULL THEN 1
                        ELSE 0
                    END AS post_liked_by_current_user
                `),
                'posts.reply_count as post_reply_count',
                'posts.reading_time_minutes as post_reading_time_minutes',
                'posts.attachments as post_attachments',
                'posts.repost_count as post_repost_count',
                this.db.raw(`
                    CASE
                        WHEN reposts.account_id IS NOT NULL THEN 1
                        ELSE 0
                    END AS post_reposted_by_current_user
                `),
                'posts.ap_id as post_ap_id',
                'posts.quote as post_quote',
                // Author fields
                'author_account.id as author_id',
                'author_account.ap_id as author_ap_id',
                'author_account.name as author_name',
                'author_account.username as author_username',
                'author_account.url as author_url',
                'author_account.ap_id as author_ap_id',
                'author_account.webfinger_host as author_webfinger_host',
                'author_account.avatar_url as author_avatar_url',
                this.db.raw(`
                    CASE
                        WHEN follows_author.following_id IS NOT NULL THEN 1
                        ELSE 0
                    END AS author_followed_by_current_user
                `),
                // Reposter fields
                'reposter_account.id as reposter_id',
                'reposter_account.ap_id as reposter_ap_id',
                'reposter_account.name as reposter_name',
                'reposter_account.username as reposter_username',
                'reposter_account.url as reposter_url',
                'reposter_account.ap_id as reposter_ap_id',
                'reposter_account.webfinger_host as reposter_webfinger_host',
                'reposter_account.avatar_url as reposter_avatar_url',
                this.db.raw(`
                    CASE
                        WHEN follows_reposter.following_id IS NOT NULL THEN 1
                        ELSE 0
                    END AS reposter_followed_by_current_user
                `),
                // Outbox fields
                'outboxes.published_at as outbox_published_at',
                'outboxes.outbox_type as outbox_type',
            )
            .innerJoin('posts', 'posts.id', 'outboxes.post_id')
            .innerJoin(
                'accounts as author_account',
                'author_account.id',
                'posts.author_id',
            )
            .leftJoin('accounts as reposter_account', function () {
                this.on(
                    'reposter_account.id',
                    '=',
                    'outboxes.account_id',
                ).andOnVal(
                    'outboxes.outbox_type',
                    '=',
                    OutboxType.Repost.toString(),
                );
            })
            .leftJoin('follows as follows_author', function () {
                this.on(
                    'follows_author.following_id',
                    'author_account.id',
                ).andOnVal(
                    'follows_author.follower_id',
                    '=',
                    contextAccountId.toString(),
                );
            })
            .leftJoin('follows as follows_reposter', function () {
                this.on(
                    'follows_reposter.following_id',
                    'reposter_account.id',
                ).andOnVal(
                    'follows_reposter.follower_id',
                    '=',
                    contextAccountId.toString(),
                );
            })
            .leftJoin('likes', function () {
                this.on('likes.post_id', 'posts.id').andOnVal(
                    'likes.account_id',
                    '=',
                    contextAccountId.toString(),
                );
            })
            .leftJoin('reposts', function () {
                this.on('reposts.post_id', 'posts.id').andOnVal(
                    'reposts.account_id',
                    '=',
                    contextAccountId.toString(),
                );
            })
            .where('outboxes.account_id', account.id)
            .modify((query) => {
                if (onlyReplies) {
                    query
                        .where('outboxes.outbox_type', OutboxType.Reply)
                        .select(
                            'parent_post.ap_id as parent_post_ap_id',
                            'parent_post.type as parent_post_type',
                            'parent_post.deleted_at as parent_post_deleted_at',
                            'parent_author.ap_id as parent_author_ap_id',
                            'parent_author.name as parent_author_name',
                            'parent_author.username as parent_author_username',
                            'parent_author.url as parent_author_url',
                            'parent_author.webfinger_host as parent_author_webfinger_host',
                        )
                        .leftJoin(
                            'posts as parent_post',
                            'parent_post.id',
                            'posts.in_reply_to',
                        )
                        .leftJoin(
                            'accounts as parent_author',
                            'parent_author.id',
                            'parent_post.author_id',
                        );
                } else {
                    query.whereNot('outboxes.outbox_type', OutboxType.Reply);
                }
            })
            .modify((query) => {
                if (cursor) {
                    query.where('outboxes.published_at', '<', cursor);
                }
            })
            .orderBy('outboxes.published_at', 'desc')
            .orderBy('outboxes.id', 'desc')
            .limit(limit + 1);

        const results = await query;

        const hasMore = results.length > limit;
        const paginatedResults = results.slice(0, limit);
        const lastResult = paginatedResults[paginatedResults.length - 1];
        const quotes = await this.quotedPostView.getByIds(
            paginatedResults.map(
                (result: GetProfileDataResultRow) => result.post_quote,
            ),
            contextAccountId,
        );

        return ok({
            results: paginatedResults.map((result: GetProfileDataResultRow) =>
                this.mapToPostDTO(result, contextAccountId, quotes),
            ),
            nextCursor:
                hasMore && lastResult ? lastResult.outbox_published_at : null,
        });
    }

    async getPostsByRemoteLookUp(
        currentContextAccountId: number,
        currentContextAccountApId: URL,
        apId: URL,
        cursor: string | null,
        account?: Account | null,
        onlyReplies = false,
    ): Promise<Result<AccountPosts, GetPostsError>> {
        const context = this.fedifyContextFactory.getFedifyContext();

        const documentLoader = await context.getDocumentLoader({
            identifier: 'index',
        });

        // Lookup actor by handle
        const actor = await lookupObject(apId, { documentLoader });

        if (!isActor(actor)) {
            return error('not-an-actor');
        }

        // Retrieve actor's posts
        // If a next parameter was provided, use it to retrieve a specific page of
        // posts. Otherwise, retrieve the first page of posts
        const result: AccountPosts = {
            results: [],
            nextCursor: null,
        };

        let page: CollectionPage | null = null;

        // Check if current user follows the account whose posts we're viewing
        const currentUserFollowsProfileAccount = account
            ? !!(await this.db('follows')
                  .where({
                      follower_id: currentContextAccountId,
                      following_id: account.id,
                  })
                  .first())
            : false;

        try {
            if (cursor) {
                // Ensure the next parameter is for the same host as the actor. We
                // do this to prevent blindly passing URIs to lookupObject (i.e next
                // param has been tampered with)
                const nextUrl = new URL(cursor);
                const { host: actorHost } = actor?.id || new URL('');
                const { host: nextHost } = nextUrl;

                if (actorHost !== nextHost) {
                    return error('invalid-next-parameter');
                }

                page = (await lookupObject(nextUrl, {
                    documentLoader,
                })) as CollectionPage | null;

                // Check that we have a valid page
                if (!(page instanceof CollectionPage) || !page?.itemIds) {
                    page = null;
                }
            } else {
                const outbox = await actor.getOutbox();

                if (outbox) {
                    page = await outbox.getFirst();
                }
            }
        } catch (_err) {
            return error('error-getting-outbox');
        }

        if (!page) {
            return error('no-page-found');
        }

        for await (const item of page.getItems()) {
            try {
                if (!(item instanceof Activity)) {
                    continue;
                }

                const object = await item.getObject();
                if (!object) {
                    continue;
                }
                const attributedTo = await object.getAttribution();
                if (!attributedTo) {
                    continue;
                }

                const activityObject = (await item.toJsonLd({
                    format: 'compact',
                })) as unknown;

                if (
                    typeof activityObject !== 'object' ||
                    activityObject === null
                ) {
                    continue;
                }

                const activity = activityObject as {
                    type: string;
                    object: {
                        id: string;
                        type: string;
                        name?: string;
                        preview?: { content?: string };
                        summary?: string;
                        sensitive?: boolean;
                        content?: string;
                        url?: string;
                        image?: string | null;
                        published?: string;
                        liked?: boolean;
                        likeCount?: number;
                        replyCount?: number;
                        attachment?: Array<{
                            type?: string;
                            mediaType?: string;
                            name?: string;
                            url: string;
                        }>;
                        attributedTo: {
                            id: string;
                            preferredUsername: string;
                            name?: string;
                            icon?: { url?: string };
                            followedByMe?: boolean;
                        };
                        authored?: boolean;
                        repostCount?: number;
                        reposted?: boolean;
                        inReplyTo?: unknown;
                        tag?: Array<{
                            type: string;
                            name: string;
                            href: string;
                        }>;
                    };
                    actor: {
                        id: string;
                        preferredUsername: string;
                        name?: string;
                        icon?: { url?: string };
                        followedByMe?: boolean;
                    };
                };

                const isReply = Boolean(activity.object.inReplyTo);
                const isWanted = onlyReplies
                    ? isReply && activity.type !== 'Announce'
                    : !isReply;

                if (!isWanted) {
                    continue;
                }

                if (activity?.object?.content) {
                    activity.object.content = sanitizeHtmlForInline(
                        activity.object.content,
                    );
                }

                activity.object.authored =
                    currentContextAccountApId.toString() === activity.actor.id;

                // Add counters & flags to the object
                activity.object.likeCount = 0;
                activity.object.replyCount = 0;
                activity.object.repostCount = 0;
                activity.object.liked = false;
                activity.object.reposted = false;

                if (object?.id) {
                    const post = await this.getByApId(object.id);

                    activity.object.likeCount = post ? post.like_count : 0;
                    activity.object.replyCount = post ? post.reply_count : 0;
                    activity.object.repostCount = post ? post.repost_count : 0;

                    activity.object.liked = post
                        ? await this.isLikedByAccount(
                              post.id!,
                              currentContextAccountId,
                          )
                        : false;

                    activity.object.reposted = post
                        ? await this.isRepostedByAccount(
                              post.id!,
                              currentContextAccountId,
                          )
                        : false;
                }

                if (typeof activity.actor === 'string') {
                    const actorJson = await actor.toJsonLd({
                        format: 'compact',
                    });
                    if (typeof actorJson === 'object' && actorJson !== null) {
                        activity.actor = actorJson as typeof activity.actor;
                    }
                }

                if (typeof activity.object.attributedTo === 'string') {
                    const attributedTo = await lookupObject(
                        activity.object.attributedTo,
                        { documentLoader },
                    );
                    activity.object.attributedTo = {
                        id: activity.object.attributedTo,
                        preferredUsername: '',
                    };
                    if (isActor(attributedTo)) {
                        const attributedToJson = await attributedTo.toJsonLd({
                            format: 'compact',
                        });
                        if (
                            typeof attributedToJson === 'object' &&
                            attributedToJson !== null
                        ) {
                            activity.object.attributedTo =
                                attributedToJson as typeof activity.object.attributedTo;
                        }
                    } else if (activity.type === 'Announce') {
                        // If the attributedTo is not an actor, it is a repost and we don't want to show it
                        continue;
                    }
                }

                // Check if current user follows the post author
                let authorFollowedByMe = currentUserFollowsProfileAccount;
                activity.actor.followedByMe = currentUserFollowsProfileAccount;

                if (activity.type === 'Announce') {
                    const authorAccount = await this.getAccountByApId(
                        new URL(activity.object.attributedTo.id),
                    );

                    if (authorAccount) {
                        const followsAuthor = await this.db('follows')
                            .where({
                                follower_id: currentContextAccountId,
                                following_id: authorAccount.id,
                            })
                            .first();

                        authorFollowedByMe = !!followsAuthor;
                    } else {
                        authorFollowedByMe = false;
                    }
                }

                activity.object.attributedTo.followedByMe = authorFollowedByMe;

                if (activity.object.tag && activity.object.type === 'Note') {
                    const mentionedAccounts: Mention[] = [];
                    const tags = Array.isArray(activity.object.tag)
                        ? activity.object.tag
                        : [activity.object.tag];

                    const mentions = tags.filter(
                        (tag) => tag.type === 'Mention',
                    );

                    for (const mention of mentions) {
                        const account = await this.getMentionedAccount(
                            new URL(mention.href),
                            mention.name,
                        );

                        if (!isError(account)) {
                            mentionedAccounts.push(getValue(account));
                        }
                    }
                    activity.object.content = ContentPreparer.updateMentions(
                        activity.object.content ?? '',
                        mentionedAccounts,
                    );
                }

                result.results.push(this.mapActivityToPostDTO(activity));
            } catch (_err) {
                // If we can't map a post to an activity, skip it
                // This ensures that a single invalid or unreachable post doesn't block the API from returning valid posts
            }
        }

        result.nextCursor = page.nextId
            ? encodeURIComponent(page.nextId.toString())
            : null;

        return ok(result);
    }

    async getPostsLikedByAccount(
        accountId: number,
        limit: number,
        cursor: string | null,
    ): Promise<AccountPosts> {
        const query = this.db('likes')
            .select(
                'likes.id as likes_id',
                // Post fields
                'posts.id as post_id',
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
                'posts.like_count as post_like_count',
                this.db.raw('1 AS post_liked_by_current_user'), // Since we are selecting from `likes`, this is always 1
                'posts.reply_count as post_reply_count',
                'posts.reading_time_minutes as post_reading_time_minutes',
                'posts.attachments as post_attachments',
                'posts.repost_count as post_repost_count',
                this.db.raw(
                    `CASE
                        WHEN reposts.post_id IS NOT NULL THEN 1
                        ELSE 0
                    END AS post_reposted_by_current_user`,
                ),
                'posts.ap_id as post_ap_id',
                'posts.quote as post_quote',
                // Author fields
                'author_account.id as author_id',
                'author_account.ap_id as author_ap_id',
                'author_account.name as author_name',
                'author_account.username as author_username',
                'author_account.url as author_url',
                'author_account.ap_id as author_ap_id',
                'author_account.webfinger_host as author_webfinger_host',
                'author_account.avatar_url as author_avatar_url',
                this.db.raw(`
                    CASE
                        WHEN follows_author.following_id IS NOT NULL THEN 1
                        ELSE 0
                    END AS author_followed_by_current_user
                `),
                // Reposter fields
                'reposter_account.id as reposter_id',
                'reposter_account.ap_id as reposter_ap_id',
                'reposter_account.name as reposter_name',
                'reposter_account.username as reposter_username',
                'reposter_account.url as reposter_url',
                'reposter_account.ap_id as reposter_ap_id',
                'reposter_account.webfinger_host as reposter_webfinger_host',
                'reposter_account.avatar_url as reposter_avatar_url',
                this.db.raw('0 as reposter_followed_by_current_user'),
            )
            .innerJoin('posts', 'posts.id', 'likes.post_id')
            .innerJoin(
                'accounts as author_account',
                'author_account.id',
                'posts.author_id',
            )
            .leftJoin('reposts', function () {
                this.on('reposts.post_id', 'posts.id').andOnVal(
                    'reposts.account_id',
                    '=',
                    accountId.toString(),
                );
            })
            .leftJoin(
                'accounts as reposter_account',
                'reposter_account.id',
                'reposts.account_id',
            )
            .leftJoin('follows as follows_author', function () {
                this.on(
                    'follows_author.following_id',
                    'author_account.id',
                ).andOnVal(
                    'follows_author.follower_id',
                    '=',
                    accountId.toString(),
                );
            })
            .where('likes.account_id', accountId)
            .modify((query) => {
                if (cursor) {
                    query.where('likes.id', '<', cursor);
                }
            })
            .where('posts.in_reply_to', null)
            .orderBy('likes.id', 'desc')
            .limit(limit + 1);

        const results = await query;

        const hasMore = results.length > limit;
        const paginatedResults = results.slice(0, limit);
        const lastResult = paginatedResults[paginatedResults.length - 1];
        const quotes = await this.quotedPostView.getByIds(
            paginatedResults.map(
                (result: GetProfileDataResultRow) => result.post_quote,
            ),
            accountId,
        );

        return {
            results: paginatedResults.map((result: GetProfileDataResultRow) =>
                this.mapToPostDTO(result, accountId, quotes),
            ),
            nextCursor: hasMore ? lastResult.likes_id.toString() : null,
        };
    }

    /**
     * Map a database result row to a PostDTO
     * @param result - The database result row
     * @param contextAccountId - The ID of the account that is viewing the posts
     * @param quotes - Quoted posts keyed by post ID, from QuotedPostView
     * @returns A PostDTO
     */
    mapToPostDTO(
        result: GetProfileDataResultRow,
        contextAccountId: number,
        quotes: Map<number, QuotedPostDTO>,
    ): PostDTO {
        return {
            id: result.post_ap_id,
            type: result.post_type,
            title: normalizePlainText(result.post_title ?? ''),
            excerpt: result.post_excerpt ?? '',
            summary: result.post_summary ?? null,
            sensitive: Boolean(result.post_sensitive),
            contentWarning: result.post_content_warning ?? null,
            content: sanitizeHtmlForInline(result.post_content ?? ''),
            url: result.post_url,
            featureImageUrl: result.post_image_url ?? null,
            publishedAt: result.post_published_at,
            likeCount: result.post_like_count,
            likedByMe: result.post_liked_by_current_user === 1,
            replyCount: result.post_reply_count,
            readingTimeMinutes: result.post_reading_time_minutes,
            attachments: result.post_attachments
                ? result.post_attachments.map((attachment) => ({
                      type: attachment.type ?? '',
                      mediaType: attachment.mediaType ?? '',
                      name: attachment.name ?? '',
                      url: attachment.url,
                  }))
                : [],
            author: {
                id: result.author_id.toString(),
                handle: getAccountHandle(
                    getStoredAccountHandleHost({
                        webfingerHost: result.author_webfinger_host,
                        url: result.author_url,
                        apId: result.author_ap_id,
                    }),
                    result.author_username,
                ),
                name: result.author_name ?? '',
                url: result.author_url ?? '',
                avatarUrl: result.author_avatar_url ?? '',
                followedByMe: result.author_followed_by_current_user === 1,
            },
            authoredByMe: result.author_id === contextAccountId,
            repostCount: result.post_repost_count,
            repostedByMe: result.post_reposted_by_current_user === 1,
            repostedBy: result.reposter_id
                ? {
                      id: result.reposter_id.toString(),
                      handle: getAccountHandle(
                          getStoredAccountHandleHost({
                              webfingerHost: result.reposter_webfinger_host,
                              url: result.reposter_url,
                              apId: result.reposter_ap_id,
                          }),
                          result.reposter_username,
                      ),
                      name: result.reposter_name ?? '',
                      url: result.reposter_url ?? '',
                      avatarUrl: result.reposter_avatar_url ?? '',
                      followedByMe:
                          result.reposter_followed_by_current_user === 1,
                  }
                : null,
            inReplyTo: this.mapInReplyTo(result),
            quote:
                result.post_quote === null
                    ? null
                    : (quotes.get(result.post_quote) ?? null),
        };
    }

    private mapInReplyTo(
        result: GetProfileDataResultRow,
    ): PostDTO['inReplyTo'] {
        const parentApId = result.parent_post_ap_id;

        if (!parentApId) {
            return null;
        }

        const type =
            result.parent_post_deleted_at != null
                ? PostType.Tombstone
                : (result.parent_post_type ?? PostType.Note);

        if (!result.parent_author_username) {
            return { id: parentApId, type, author: null };
        }

        return {
            id: parentApId,
            type,
            author: {
                handle: getAccountHandle(
                    getStoredAccountHandleHost({
                        webfingerHost:
                            result.parent_author_webfinger_host ?? null,
                        url: result.parent_author_url ?? null,
                        apId: result.parent_author_ap_id ?? null,
                    }),
                    result.parent_author_username,
                ),
                name: result.parent_author_name ?? '',
                url:
                    result.parent_author_url ||
                    result.parent_author_ap_id ||
                    '',
            },
        };
    }

    // TODO: Clean up the any type
    mapActivityToPostDTO(
        // biome-ignore lint/suspicious/noExplicitAny: Legacy code needs proper typing
        activity: any,
    ): PostDTO {
        const object = activity.object;
        const actor = activity.actor;
        const attributedTo = object.attributedTo;
        const parentId = normalizeInReplyToId(object.inReplyTo);

        const sensitive = object.sensitive === true;
        const { summary, contentWarning } = classifySummary(
            sensitive,
            firstStringValue(object.summary),
        );
        const excerpt = firstStringValue(object.preview?.content);

        return {
            id: object.id,
            type: object.type === 'Article' ? PostType.Article : PostType.Note,
            title: normalizePlainText(object.name || ''),
            // Previews and summaries are HTML in ActivityPub, but plain text in
            // our API: posts stored from incoming activities go through the same
            // conversion
            excerpt: excerpt ? ContentPreparer.regenerateExcerpt(excerpt) : '',
            summary:
                (summary && ContentPreparer.regenerateExcerpt(summary)) || null,
            sensitive,
            contentWarning: contentWarning
                ? ContentPreparer.regenerateContentWarning(contentWarning)
                : null,
            content: object.content || '',
            url: object.url || '',
            featureImageUrl: object.image || null,
            publishedAt: new Date(object.published || ''),
            likeCount: object.likeCount || 0,
            likedByMe: object.liked || false,
            replyCount: object.replyCount || 0,
            readingTimeMinutes: 0,
            attachments: object.attachment || [],
            author: {
                id: attributedTo.id,
                handle: getAccountHandle(
                    new URL(attributedTo.id).host,
                    attributedTo.preferredUsername,
                ),
                name: attributedTo.name || '',
                url: attributedTo.id,
                avatarUrl: attributedTo.icon?.url || '',
                followedByMe: attributedTo.followedByMe || false,
            },
            authoredByMe: object.authored || false,
            repostCount: object.repostCount || 0,
            repostedByMe: object.reposted || false,
            repostedBy:
                activity.type === 'Announce'
                    ? {
                          id: actor.id,
                          handle: getAccountHandle(
                              new URL(actor.id).host,
                              actor.preferredUsername,
                          ),
                          name: actor.name || '',
                          url: actor.id,
                          avatarUrl: actor.icon?.url || '',
                          followedByMe: actor.followedByMe || false,
                      }
                    : null,
            // Remote parents: type unknown — client opens the current reply thread.
            inReplyTo: parentId
                ? { id: parentId, type: null, author: null }
                : null,
            // Posts fetched from a remote outbox are not stored, so their
            // quotes have not been verified
            quote: null,
        };
    }

    private async isLikedByAccount(postId: number, accountId: number) {
        const result = await this.db('likes')
            .where({
                post_id: postId,
                account_id: accountId,
            })
            .first();

        return result !== undefined;
    }

    private async isRepostedByAccount(postId: number, accountId: number) {
        const result = await this.db('reposts')
            .where({
                post_id: postId,
                account_id: accountId,
            })
            .first();

        return result !== undefined;
    }

    private async getByApId(apId: URL) {
        const result = await this.db('posts')
            .select('id', 'like_count', 'reply_count', 'repost_count')
            .whereRaw('posts.ap_id_hash = UNHEX(SHA2(?, 256))', [apId.href])
            .first();

        return result || null;
    }

    private async getAccountByApId(apId: URL) {
        const result = await this.db('accounts')
            .select('id', 'username', 'ap_id', 'url')
            .whereRaw('accounts.ap_id_hash = UNHEX(SHA2(?, 256))', [apId.href])
            .first();

        return result || null;
    }

    private async getMentionedAccount(
        apId: URL,
        name: string,
    ): Promise<Result<Mention, AccountFetchError>> {
        const accountResult = await this.getAccountByApId(apId);
        let account: Account | null = null;
        if (accountResult) {
            account = {
                id: accountResult.id,
                apId: new URL(accountResult.ap_id),
                username: accountResult.username,
                url: new URL(accountResult.url),
            } as Account;
        } else {
            try {
                const context = this.fedifyContextFactory.getFedifyContext();
                const documentLoader = await context.getDocumentLoader({
                    identifier: 'index',
                });
                const actor = await lookupObject(apId, { documentLoader });

                if (actor === null) {
                    return error('not-found');
                }

                if (!isActor(actor)) {
                    return error('not-an-actor');
                }

                account = {
                    apId: actor.id,
                    username: actor.preferredUsername,
                    url: actor.url,
                } as Account;
            } catch (_err) {
                return error('network-failure');
            }
        }

        return ok({
            name: name,
            href: apId,
            account,
        });
    }
}
