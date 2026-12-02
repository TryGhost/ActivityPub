import { beforeEach, describe, expect, it, vi } from 'vitest';

import * as Sentry from '@sentry/node';

import type { AccountEntity } from '@/account/account.entity';
import type { AppContext } from '@/app';
import type { FeedService } from '@/feed/feed.service';
import { FeedController } from '@/http/api/feed.controller';
import type { QuotedPostDTO } from '@/http/api/types';
import type { QuotedPostView } from '@/http/api/views/quoted-post.view';
import { PostType } from '@/post/post.entity';
import type { PostInteractionCountsService } from '@/post/post-interaction-counts.service';
import type { Site } from '@/site/site.service';
import { createTestInternalAccount } from '@/test/account-entity-test-helpers';

vi.mock('@sentry/node', () => {
    return {
        captureException: vi.fn(),
    };
});

describe('Feed API', () => {
    let feedService: FeedService;
    let postInteractionCountsService: PostInteractionCountsService;
    let feedController: FeedController;
    let site: Site;
    let account: AccountEntity;
    let ctx: AppContext;
    let quotedPostView: QuotedPostView;

    const quotedPost: QuotedPostDTO = {
        id: 'https://quoted.example/post/555',
        type: PostType.Note,
        title: '',
        excerpt: '',
        summary: null,
        sensitive: false,
        contentWarning: null,
        content: '<p>The quoted post</p>',
        url: 'https://quoted.example/post/555',
        featureImageUrl: null,
        publishedAt: new Date('2025-02-20T10:00:00Z'),
        attachments: [],
        author: {
            id: '654',
            handle: '@quoted@quoted.example',
            name: 'Quoted Author',
            url: 'https://quoted.example/users/quoted',
            avatarUrl: '',
            followedByMe: false,
        },
    };

    function getMockFeedData(options: {
        accountId: number;
        feedType: 'Inbox';
        limit: number;
        cursor: string | null;
    }) {
        if (
            options.accountId === account.id &&
            options.feedType === 'Inbox' &&
            options.limit === 2 &&
            options.cursor === null
        ) {
            return {
                results: [
                    {
                        post_id: 789,
                        post_type: PostType.Article,
                        post_title: 'Post 789',
                        post_excerpt: 'Excerpt 789',
                        post_summary: null,
                        post_sensitive: 1,
                        post_content_warning: 'Sensitive topic',
                        post_content: 'Content 789',
                        post_url: 'https://example.com/post-789',
                        post_image_url:
                            'https://example.com/images/post-789.png',
                        post_published_at: new Date(),
                        post_like_count: 1,
                        post_liked_by_user: 0,
                        post_reply_count: 2,
                        post_reading_time_minutes: 3,
                        post_repost_count: 4,
                        post_reposted_by_user: 0,
                        post_ap_id:
                            'https://example.com/.activitypub/post/post-789',
                        post_quote: null,
                        author_id: 987,
                        author_name: 'Foo Bar',
                        author_username: 'foobar',
                        author_url: 'https://example.com/foobar',
                        author_webfinger_host: null,
                        author_avatar_url: null,
                        author_followed_by_user: 0,
                        reposter_id: null,
                        reposter_name: null,
                        reposter_username: null,
                        reposter_url: null,
                        reposter_webfinger_host: null,
                        reposter_avatar_url: null,
                        post_attachments: [
                            {
                                type: 'Image',
                                mediaType: 'image/jpeg',
                                name: 'test.jpg',
                                url: 'https://example.com/test.jpg',
                            },
                            {
                                type: 'Image',
                                mediaType: 'image/jpeg',
                                name: 'test1.jpg',
                                url: 'https://example.com/test1.jpg',
                            },
                        ],
                    },
                    {
                        post_id: 790,
                        post_type: PostType.Article,
                        post_title: 'Post 790',
                        post_excerpt: 'Excerpt 790',
                        post_summary: 'Custom excerpt',
                        post_sensitive: 1,
                        post_content_warning: null,
                        post_content: 'Content 790',
                        post_url: 'https://example.com/post-790',
                        post_image_url:
                            'https://example.com/images/post-790.png',
                        post_published_at: new Date(),
                        post_like_count: 0,
                        post_liked_by_user: 0,
                        post_reply_count: 1,
                        post_reading_time_minutes: 2,
                        post_repost_count: 3,
                        post_reposted_by_user: 1,
                        post_ap_id:
                            'https://example.com/.activitypub/post/post-790',
                        post_quote: 555,
                        author_id: 987,
                        author_name: 'Foo Bar',
                        author_username: 'foobar',
                        author_url: 'https://example.com/foobar',
                        author_webfinger_host: null,
                        author_avatar_url: null,
                        author_followed_by_user: 0,
                        reposter_id: 654,
                        reposter_name: 'Baz Qux',
                        reposter_username: 'bazqux',
                        reposter_url: 'https://example.com/bazqux',
                        reposter_webfinger_host: null,
                        reposter_avatar_url:
                            'https://example.com/images/bazqux.png',
                        post_attachments: [],
                    },
                ],
                nextCursor: null,
            };
        }

        return {
            results: [],
            nextCursor: null,
        };
    }

    beforeEach(async () => {
        vi.setSystemTime(new Date('2025-02-24T16:40:00Z'));

        site = {
            id: 123,
            host: 'example.com',
            webhook_secret: 'secret',
            ghost_uuid: 'e604ed82-188c-4f55-a5ce-9ebfb4184970',
        };

        account = await createTestInternalAccount(456, {
            host: new URL('http://example.com'),
            username: 'foobar',
            name: 'Foo Bar',
            bio: 'Just a foobar',
            url: null,
            avatarUrl: new URL('http://example.com/avatar/foobar.png'),
            bannerImageUrl: new URL('http://example.com/banner/foobar.png'),
            customFields: null,
        });

        postInteractionCountsService = {
            requestUpdate: vi.fn().mockResolvedValue(undefined),
        } as unknown as PostInteractionCountsService;

        feedService = {} as FeedService;

        quotedPostView = {
            getByIds: vi
                .fn()
                .mockResolvedValue(
                    new Map<number, QuotedPostDTO>([[555, quotedPost]]),
                ),
        } as unknown as QuotedPostView;

        feedController = new FeedController(
            feedService,
            postInteractionCountsService,
            quotedPostView,
        );

        ctx = {
            req: {
                query: (key: string) => {
                    if (key === 'next') {
                        return null;
                    }
                    if (key === 'limit') {
                        return '2';
                    }
                    return null;
                },
            },
            get: (key: string) => {
                if (key === 'site') {
                    return site;
                }
                if (key === 'account') {
                    return account;
                }
                if (key === 'logger') {
                    return {
                        error: vi.fn(),
                    };
                }
            },
        } as unknown as AppContext;
    });

    describe('retrieving a feed', () => {
        it('should return a list of posts', async () => {
            feedService.getFeedData = vi
                .fn()
                .mockImplementation(getMockFeedData);

            const response = await feedController.getReaderFeed(ctx);

            expect(response.status).toBe(200);
            const body = await response.json();
            expect(body.posts).toHaveLength(2);
            expect(body.posts[0]).toMatchObject({
                id: 'https://example.com/.activitypub/post/post-789',
                sensitive: true,
                summary: null,
                contentWarning: 'Sensitive topic',
            });
            expect(body.posts[1]).toMatchObject({
                id: 'https://example.com/.activitypub/post/post-790',
                sensitive: true,
                summary: 'Custom excerpt',
                contentWarning: null,
            });
            expect(quotedPostView.getByIds).toHaveBeenCalledWith(
                [null, 555],
                account.id,
            );
            expect(body.posts[0].quote).toBeNull();
            expect(body.posts[1].quote.id).toBe(quotedPost.id);
            await expect(body).toMatchFileSnapshot('./__snapshots__/feed.json');
        });

        it('should request an update of the interaction counts for the posts in the feed', async () => {
            feedService.getFeedData = vi
                .fn()
                .mockImplementation(getMockFeedData);

            await feedController.getReaderFeed(ctx);

            expect(
                postInteractionCountsService.requestUpdate,
            ).toHaveBeenCalledWith(site.host, [789, 790]);
        });

        it('should handle errors when requesting an update of the interaction counts for the posts in the feed', async () => {
            feedService.getFeedData = vi
                .fn()
                .mockImplementation(getMockFeedData);

            const error = new Error('foo bar baz');

            postInteractionCountsService.requestUpdate = vi
                .fn()
                .mockRejectedValue(error);

            const response = await feedController.getReaderFeed(ctx);

            expect(Sentry.captureException).toHaveBeenCalledWith(error);

            // Even though the request update failed, the response should
            // still be returned
            expect(response.status).toBe(200);
            const body = await response.json();
            expect(body.posts).toHaveLength(2);
        });

        it('should sanitize post titles in the feed response', async () => {
            const baseResult = getMockFeedData({
                accountId: account.id,
                feedType: 'Inbox',
                limit: 2,
                cursor: null,
            }).results[0];

            feedService.getFeedData = vi.fn().mockResolvedValue({
                results: [
                    {
                        ...baseResult,
                        post_title:
                            'Hello <script>alert("xss")</script><strong>world</strong>',
                    },
                ],
                nextCursor: null,
            });

            const response = await feedController.getReaderFeed(ctx);
            const body = await response.json();

            expect(body.posts[0].title).toContain('Hello');
            expect(body.posts[0].title).toContain('world');
            expect(body.posts[0].title).not.toContain('<script');
            expect(body.posts[0].title).not.toContain('alert("xss")');
        });
    });
});
