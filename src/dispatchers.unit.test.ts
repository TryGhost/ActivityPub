import { beforeEach, describe, expect, it, vi } from 'vitest';

import { exportJwk } from '@fedify/fedify';
import { Accept, Announce, Create, Follow, Person, Undo } from '@fedify/vocab';

import type { Account, AccountEntity } from '@/account/account.entity';
import type { AccountService } from '@/account/account.service';
import type { AccountMoveService } from '@/account/account-move.service';
import type { Account as AccountType } from '@/account/types';
import type { FollowersService } from '@/activitypub/followers.service';
import type { FedifyContext, FedifyRequestContext } from '@/app';
import {
    ACTIVITYPUB_COLLECTION_PAGE_SIZE,
    ACTOR_DEFAULT_HANDLE,
} from '@/constants';
import { error, ok } from '@/core/result';
import {
    actorDispatcher,
    createAcceptHandler,
    createFollowersCounter,
    createFollowersDispatcher,
    createFollowingCounter,
    createFollowingDispatcher,
    createOutboxCounter,
    createOutboxDispatcher,
    createUndoHandler,
    keypairDispatcher,
    likedDispatcher,
} from '@/dispatchers';
import type { HostDataContextLoader } from '@/http/host-data-context-loader';
import type { ModerationService } from '@/moderation/moderation.service';
import { TAGS_PUB_DOMAIN } from '@/post/hashtag';
import { OutboxType, Post, PostType } from '@/post/post.entity';
import type { KnexPostRepository } from '@/post/post.repository.knex';
import type { PostService } from '@/post/post.service';
import type { Site } from '@/site/site.service';
import { generateTestCryptoKeyPair } from '@/test/crypto-key-pair';

vi.mock('@/app', () => ({
    fedify: {
        createContext: vi.fn(),
    },
}));

describe('dispatchers', () => {
    let mockPost: Post;
    let mockAccount: AccountEntity;
    let mockSite: Site;

    const cursor = new Date().toISOString();

    beforeEach(async () => {
        mockAccount = {
            id: 1,
            username: 'testuser',
            name: 'Test Site',
            bio: 'Test description',
            url: new URL('https://example.com/'),
            avatarUrl: new URL('https://example.com/icon.png'),
            bannerImageUrl: new URL('https://example.com/banner.png'),
            apId: new URL('https://example.com/user/testuser'),
            apInbox: new URL('https://example.com/user/testuser/inbox'),
            isInternal: true,
        } as AccountEntity;

        mockSite = {
            id: 1,
            host: 'example.com',
            webhook_secret: 'test-secret',
            ghost_uuid: 'e604ed82-188c-4f55-a5ce-9ebfb4184970',
        } as Site;

        mockPost = Post.createFromData(mockAccount, {
            type: PostType.Article,
            title: 'Test Post',
            content: 'Test Content',
            apId: new URL('https://example.com/post/123'),
            url: new URL('https://example.com/post/123'),
        });

        vi.clearAllMocks();
    });

    describe('likedDispatcher', () => {
        it('returns an empty array', async () => {
            const ctx = {
                getObjectUri(_type: unknown, data: Record<string, string>) {
                    return new URL(`https://site.com/${data.id}`);
                },
                data: {
                    globaldb: {
                        get() {
                            return {};
                        },
                    },
                },
            } as unknown as FedifyRequestContext;

            const result = await likedDispatcher(
                ctx,
                ACTOR_DEFAULT_HANDLE,
                null,
            );

            expect(result.items).toEqual([]);
            expect(result.nextCursor).toEqual(null);
        });
    });

    describe('outboxDispatcher', () => {
        const mockHostDataContextLoaderForOutbox = {
            loadDataForHost: vi.fn(),
        } as unknown as HostDataContextLoader;

        const mockPostServiceForOutbox = {
            getOutboxForAccount: vi.fn(),
        } as unknown as PostService;

        let outboxCtx: FedifyRequestContext;

        beforeEach(() => {
            outboxCtx = {
                data: {
                    logger: {
                        debug: vi.fn(),
                        info: vi.fn(),
                        error: vi.fn(),
                    },
                },
                host: 'example.com',
                request: {
                    headers: {
                        get: vi.fn().mockReturnValue('example.com'),
                    },
                },
                getObjectUri: vi
                    .fn()
                    .mockReturnValue(new URL('https://example.com/object/123')),
            } as unknown as FedifyRequestContext;

            vi.mocked(
                mockPostServiceForOutbox.getOutboxForAccount,
            ).mockResolvedValue({
                items: [
                    {
                        post: mockPost,
                        type: OutboxType.Original,
                        inReplyTo: null,
                    },
                ],
                nextCursor: null,
            });
        });

        it('returns outbox items with pagination', async () => {
            const nextCursor = new Date().toISOString();
            vi.mocked(
                mockPostServiceForOutbox.getOutboxForAccount,
            ).mockResolvedValue({
                items: [
                    {
                        post: mockPost,
                        type: OutboxType.Original,
                        inReplyTo: null,
                    },
                    {
                        post: mockPost,
                        type: OutboxType.Original,
                        inReplyTo: null,
                    },
                ],
                nextCursor: nextCursor,
            });

            vi.mocked(
                mockHostDataContextLoaderForOutbox.loadDataForHost,
            ).mockResolvedValue(
                ok({
                    site: mockSite,
                    account: mockAccount,
                }),
            );

            const dispatcher = createOutboxDispatcher(
                mockPostServiceForOutbox,
                mockHostDataContextLoaderForOutbox,
                TAGS_PUB_DOMAIN,
            );

            const result = await dispatcher(outboxCtx, 'test-handle', cursor);

            expect(
                mockPostServiceForOutbox.getOutboxForAccount,
            ).toHaveBeenCalledWith(1, cursor, ACTIVITYPUB_COLLECTION_PAGE_SIZE);
            expect(result.items).toBeDefined();
            expect(result.nextCursor).toBe(nextCursor);
        });

        it('throws error when site not found', async () => {
            vi.mocked(
                mockHostDataContextLoaderForOutbox.loadDataForHost,
            ).mockResolvedValue(error('site-not-found'));

            const dispatcher = createOutboxDispatcher(
                mockPostServiceForOutbox,
                mockHostDataContextLoaderForOutbox,
                TAGS_PUB_DOMAIN,
            );

            await expect(
                dispatcher(outboxCtx, 'test-handle', cursor),
            ).rejects.toThrow('Site not found for host: example.com');
        });

        it('throws error when account not found', async () => {
            vi.mocked(
                mockHostDataContextLoaderForOutbox.loadDataForHost,
            ).mockResolvedValue(error('account-not-found'));

            const dispatcher = createOutboxDispatcher(
                mockPostServiceForOutbox,
                mockHostDataContextLoaderForOutbox,
                TAGS_PUB_DOMAIN,
            );

            await expect(
                dispatcher(outboxCtx, 'test-handle', cursor),
            ).rejects.toThrow('Account not found for host: example.com');
        });

        it('throws error when multiple users found for site', async () => {
            vi.mocked(
                mockHostDataContextLoaderForOutbox.loadDataForHost,
            ).mockResolvedValue(error('multiple-users-for-site'));

            const dispatcher = createOutboxDispatcher(
                mockPostServiceForOutbox,
                mockHostDataContextLoaderForOutbox,
                TAGS_PUB_DOMAIN,
            );

            await expect(
                dispatcher(outboxCtx, 'test-handle', cursor),
            ).rejects.toThrow('Multiple users found for host: example.com');
        });

        it('returns null nextCursor when no more items', async () => {
            vi.mocked(
                mockPostServiceForOutbox.getOutboxForAccount,
            ).mockResolvedValue({
                items: [
                    {
                        post: mockPost,
                        type: OutboxType.Original,
                        inReplyTo: null,
                    },
                ],
                nextCursor: null,
            });

            vi.mocked(
                mockHostDataContextLoaderForOutbox.loadDataForHost,
            ).mockResolvedValue(
                ok({
                    site: mockSite,
                    account: mockAccount,
                }),
            );

            const dispatcher = createOutboxDispatcher(
                mockPostServiceForOutbox,
                mockHostDataContextLoaderForOutbox,
                TAGS_PUB_DOMAIN,
            );

            const result = await dispatcher(outboxCtx, 'test-handle', cursor);

            expect(result.nextCursor).toBeNull();
        });

        it('handles empty outbox correctly', async () => {
            vi.mocked(
                mockPostServiceForOutbox.getOutboxForAccount,
            ).mockResolvedValue({
                items: [],
                nextCursor: null,
            });

            vi.mocked(
                mockHostDataContextLoaderForOutbox.loadDataForHost,
            ).mockResolvedValue(
                ok({
                    site: mockSite,
                    account: mockAccount,
                }),
            );

            const dispatcher = createOutboxDispatcher(
                mockPostServiceForOutbox,
                mockHostDataContextLoaderForOutbox,
                TAGS_PUB_DOMAIN,
            );

            const result = await dispatcher(outboxCtx, 'test-handle', cursor);

            expect(result.items).toEqual([]);
            expect(result.nextCursor).toBeNull();
        });

        it('returns create activity for original posts', async () => {
            const originalPost = Post.createFromData(mockAccount, {
                type: PostType.Article,
                title: 'Test Post by Same Author',
                content: 'Test Content',
                apId: new URL('https://example.com/post/456'),
                url: new URL('https://example.com/post/456'),
            });

            vi.mocked(
                mockPostServiceForOutbox.getOutboxForAccount,
            ).mockResolvedValue({
                items: [
                    {
                        post: originalPost,
                        type: OutboxType.Original,
                        inReplyTo: null,
                    },
                ],
                nextCursor: null,
            });

            vi.mocked(
                mockHostDataContextLoaderForOutbox.loadDataForHost,
            ).mockResolvedValue(
                ok({
                    site: mockSite,
                    account: mockAccount,
                }),
            );

            const dispatcher = createOutboxDispatcher(
                mockPostServiceForOutbox,
                mockHostDataContextLoaderForOutbox,
                TAGS_PUB_DOMAIN,
            );

            const result = await dispatcher(outboxCtx, 'test-handle', cursor);

            expect(result.items).toHaveLength(1);
            // The result should be a Create activity
            expect(result.items[0]).toBeDefined();
        });

        it('returns announce activity for reposts', async () => {
            const differentAuthor = {
                id: 2,
                username: 'differentuser',
                apId: new URL('https://example.com/user/differentuser'),
                apInbox: new URL(
                    'https://example.com/user/differentuser/inbox',
                ),
                isInternal: false,
            } as AccountEntity;

            const postWithDifferentAuthor = Post.createFromData(
                differentAuthor,
                {
                    type: PostType.Article,
                    title: 'Test Post by Different Author',
                    content: 'Test Content',
                    apId: new URL('https://example.com/post/789'),
                    url: new URL('https://example.com/post/789'),
                },
            );

            vi.mocked(
                mockPostServiceForOutbox.getOutboxForAccount,
            ).mockResolvedValue({
                items: [
                    {
                        post: postWithDifferentAuthor,
                        type: OutboxType.Repost,
                        inReplyTo: null,
                    },
                ],
                nextCursor: null,
            });

            vi.mocked(
                mockHostDataContextLoaderForOutbox.loadDataForHost,
            ).mockResolvedValue(
                ok({
                    site: mockSite,
                    account: mockAccount,
                }),
            );

            const dispatcher = createOutboxDispatcher(
                mockPostServiceForOutbox,
                mockHostDataContextLoaderForOutbox,
                TAGS_PUB_DOMAIN,
            );

            const result = await dispatcher(outboxCtx, 'test-handle', cursor);

            expect(result.items).toHaveLength(1);
            // The result should be an Announce activity
            expect(result.items[0]).toBeDefined();
        });

        it('returns a create activity naming the parent for replies', async () => {
            const parentApId = new URL('https://other.example/post/1');
            const reply = Post.createFromData(
                {
                    ...mockAccount,
                    apFollowers: new URL(
                        'https://example.com/user/testuser/followers',
                    ),
                } as AccountEntity,
                {
                    type: PostType.Note,
                    content: 'A reply',
                    apId: new URL('https://example.com/note/1'),
                    url: new URL('https://example.com/note/1'),
                },
            );

            vi.mocked(
                mockPostServiceForOutbox.getOutboxForAccount,
            ).mockResolvedValue({
                items: [
                    {
                        post: reply,
                        type: OutboxType.Reply,
                        inReplyTo: parentApId,
                    },
                ],
                nextCursor: null,
            });

            vi.mocked(
                mockHostDataContextLoaderForOutbox.loadDataForHost,
            ).mockResolvedValue(
                ok({
                    site: mockSite,
                    account: mockAccount,
                }),
            );

            const dispatcher = createOutboxDispatcher(
                mockPostServiceForOutbox,
                mockHostDataContextLoaderForOutbox,
                TAGS_PUB_DOMAIN,
            );

            const result = await dispatcher(outboxCtx, 'test-handle', cursor);

            expect(result.items).toHaveLength(1);
            expect(result.items[0]).toBeInstanceOf(Create);
            const object = await (result.items[0] as Create).getObject();
            expect(object?.replyTargetId).toEqual(parentApId);
        });
    });

    describe('countOutboxItems', () => {
        const mockHostDataContextLoaderForOutboxCounter = {
            loadDataForHost: vi.fn(),
        } as unknown as HostDataContextLoader;

        const mockPostServiceForOutboxCounter = {
            getOutboxItemCount: vi.fn(),
        } as unknown as PostService;

        let outboxCounterCtx: FedifyRequestContext;

        beforeEach(() => {
            outboxCounterCtx = {
                data: {
                    logger: {
                        info: vi.fn(),
                        error: vi.fn(),
                    },
                },
                host: 'example.com',
            } as unknown as FedifyRequestContext;

            vi.mocked(
                mockPostServiceForOutboxCounter.getOutboxItemCount,
            ).mockResolvedValue(5);
        });

        it('returns correct count of outbox items', async () => {
            vi.mocked(
                mockHostDataContextLoaderForOutboxCounter.loadDataForHost,
            ).mockResolvedValue(
                ok({
                    site: mockSite,
                    account: mockAccount,
                }),
            );

            const countOutboxItems = createOutboxCounter(
                mockPostServiceForOutboxCounter,
                mockHostDataContextLoaderForOutboxCounter,
            );

            const result = await countOutboxItems(outboxCounterCtx);

            expect(
                mockPostServiceForOutboxCounter.getOutboxItemCount,
            ).toHaveBeenCalledWith(1);
            expect(result).toBe(5);
        });

        it('throws error when site not found', async () => {
            vi.mocked(
                mockHostDataContextLoaderForOutboxCounter.loadDataForHost,
            ).mockResolvedValue(error('site-not-found'));

            const countOutboxItems = createOutboxCounter(
                mockPostServiceForOutboxCounter,
                mockHostDataContextLoaderForOutboxCounter,
            );

            await expect(countOutboxItems(outboxCounterCtx)).rejects.toThrow(
                'Site not found for host: example.com',
            );
        });

        it('throws error when account not found', async () => {
            vi.mocked(
                mockHostDataContextLoaderForOutboxCounter.loadDataForHost,
            ).mockResolvedValue(error('account-not-found'));

            const countOutboxItems = createOutboxCounter(
                mockPostServiceForOutboxCounter,
                mockHostDataContextLoaderForOutboxCounter,
            );

            await expect(countOutboxItems(outboxCounterCtx)).rejects.toThrow(
                'Account not found for host: example.com',
            );
        });

        it('throws error when multiple users found for site', async () => {
            vi.mocked(
                mockHostDataContextLoaderForOutboxCounter.loadDataForHost,
            ).mockResolvedValue(error('multiple-users-for-site'));

            const countOutboxItems = createOutboxCounter(
                mockPostServiceForOutboxCounter,
                mockHostDataContextLoaderForOutboxCounter,
            );

            await expect(countOutboxItems(outboxCounterCtx)).rejects.toThrow(
                'Multiple users found for host: example.com',
            );
        });

        it('handles zero count correctly', async () => {
            vi.mocked(
                mockPostServiceForOutboxCounter.getOutboxItemCount,
            ).mockResolvedValue(0);

            vi.mocked(
                mockHostDataContextLoaderForOutboxCounter.loadDataForHost,
            ).mockResolvedValue(
                ok({
                    site: mockSite,
                    account: mockAccount,
                }),
            );

            const countOutboxItems = createOutboxCounter(
                mockPostServiceForOutboxCounter,
                mockHostDataContextLoaderForOutboxCounter,
            );

            const result = await countOutboxItems(outboxCounterCtx);

            expect(result).toBe(0);
        });
    });

    describe('actorDispatcher', () => {
        const mockHostDataContextLoader = {
            loadDataForHost: vi.fn(),
        } as unknown as HostDataContextLoader;

        const mockAccountService = {
            getAliases: vi.fn().mockResolvedValue([]),
        } as unknown as AccountService;
        const mockAccountMoveService = {
            getMove: vi.fn().mockResolvedValue(null),
        } as unknown as AccountMoveService;

        const mockAccountForActor: Account = {
            id: 1,
            uuid: 'test-uuid',
            username: 'testuser',
            name: 'Test User',
            bio: 'Test bio',
            url: new URL('https://example.com/user/testuser'),
            avatarUrl: new URL('https://example.com/avatar.jpg'),
            bannerImageUrl: new URL('https://example.com/banner.jpg'),
            apId: new URL('https://example.com/user/testuser'),
            apInbox: new URL('https://example.com/user/testuser/inbox'),
            apOutbox: new URL('https://example.com/user/testuser/outbox'),
            apFollowing: new URL('https://example.com/user/testuser/following'),
            apFollowers: new URL('https://example.com/user/testuser/followers'),
            apLiked: new URL('https://example.com/user/testuser/liked'),
            isInternal: true,
            customFields: null,
            webfingerHost: null,
        } as unknown as Account;

        let actorCtx: FedifyRequestContext;

        beforeEach(() => {
            actorCtx = {
                data: {
                    logger: {
                        error: vi.fn(),
                    },
                },
                host: 'example.com',
                getActorKeyPairs: vi.fn().mockResolvedValue([]),
            } as unknown as FedifyRequestContext;
            vi.mocked(mockAccountService.getAliases).mockResolvedValue([]);
            vi.mocked(mockAccountMoveService.getMove).mockResolvedValue(null);
        });

        it('returns a Person', async () => {
            vi.mocked(
                mockHostDataContextLoader.loadDataForHost,
            ).mockResolvedValue(
                ok({
                    site: mockSite,
                    account: mockAccountForActor,
                }),
            );

            const dispatcher = actorDispatcher(
                mockHostDataContextLoader,
                mockAccountService,
                mockAccountMoveService,
            );
            const result = await dispatcher(actorCtx, 'testuser');

            expect(result).not.toBeNull();
            expect(result?.id?.href).toBe('https://example.com/user/testuser');
            expect(result?.name?.toString()).toBe('Test User');
            expect(result?.preferredUsername?.toString()).toBe('testuser');
            expect(result?.summary?.toString()).toBe('Test bio');
            expect(
                mockHostDataContextLoader.loadDataForHost,
            ).toHaveBeenCalledWith('example.com');
        });

        it('returns a Person with aliases when the account has known aliases', async () => {
            vi.mocked(
                mockHostDataContextLoader.loadDataForHost,
            ).mockResolvedValue(
                ok({
                    site: mockSite,
                    account: mockAccountForActor,
                }),
            );
            vi.mocked(mockAccountService.getAliases).mockResolvedValue([
                new URL('https://mastodon.social/users/old'),
            ]);

            const dispatcher = actorDispatcher(
                mockHostDataContextLoader,
                mockAccountService,
                mockAccountMoveService,
            );
            const result = await dispatcher(actorCtx, 'testuser');
            const jsonLd = (await result?.toJsonLd({
                format: 'compact',
            })) as { alsoKnownAs?: string | string[] };

            const aliases = Array.isArray(jsonLd?.alsoKnownAs)
                ? jsonLd?.alsoKnownAs
                : jsonLd?.alsoKnownAs
                  ? [jsonLd.alsoKnownAs]
                  : [];

            expect(aliases).toContain('https://mastodon.social/users/old');
        });

        it.each([
            {
                case: 'an active claim',
                move: {
                    target: new URL('https://mastodon.social/users/new'),
                    targetHandle: '@new@mastodon.social',
                    sent: false,
                },
            },
            {
                case: 'a sent move',
                move: {
                    target: new URL('https://mastodon.social/users/new'),
                    targetHandle: '@new@mastodon.social',
                    sent: true,
                },
            },
            {
                case: 'a released claim',
                move: {
                    target: new URL('https://mastodon.social/users/new'),
                    targetHandle: '@new@mastodon.social',
                    sent: false,
                },
            },
        ])('advertises movedTo for $case', async ({ move }) => {
            vi.mocked(
                mockHostDataContextLoader.loadDataForHost,
            ).mockResolvedValue(
                ok({ site: mockSite, account: mockAccountForActor }),
            );
            vi.mocked(mockAccountMoveService.getMove).mockResolvedValue(move);

            const dispatcher = actorDispatcher(
                mockHostDataContextLoader,
                mockAccountService,
                mockAccountMoveService,
            );
            const result = await dispatcher(actorCtx, 'testuser');
            expect(result?.successorId?.href).toBe(
                'https://mastodon.social/users/new',
            );
        });

        it('returns a Person without icon when avatarUrl is null', async () => {
            const accountWithoutAvatar = {
                ...mockAccountForActor,
                avatarUrl: null,
            } as Account;

            vi.mocked(
                mockHostDataContextLoader.loadDataForHost,
            ).mockResolvedValue(
                ok({
                    site: mockSite,
                    account: accountWithoutAvatar,
                }),
            );

            const dispatcher = actorDispatcher(
                mockHostDataContextLoader,
                mockAccountService,
                mockAccountMoveService,
            );
            const result = await dispatcher(actorCtx, 'testuser');

            expect(result).not.toBeNull();
            expect(result?.iconId).toBeNull();
        });

        it('returns a Person without image when bannerImageUrl is null', async () => {
            const accountWithoutBanner = {
                ...mockAccountForActor,
                bannerImageUrl: null,
            } as Account;

            vi.mocked(
                mockHostDataContextLoader.loadDataForHost,
            ).mockResolvedValue(
                ok({
                    site: mockSite,
                    account: accountWithoutBanner,
                }),
            );

            const dispatcher = actorDispatcher(
                mockHostDataContextLoader,
                mockAccountService,
                mockAccountMoveService,
            );
            const result = await dispatcher(actorCtx, 'testuser');

            expect(result).not.toBeNull();
            expect(result?.imageId).toBeNull();
        });

        it('returns null when site is not found', async () => {
            vi.mocked(
                mockHostDataContextLoader.loadDataForHost,
            ).mockResolvedValue(error('site-not-found'));

            const dispatcher = actorDispatcher(
                mockHostDataContextLoader,
                mockAccountService,
                mockAccountMoveService,
            );
            const result = await dispatcher(actorCtx, 'testuser');

            expect(result).toBeNull();
        });

        it('returns null when account is not found', async () => {
            vi.mocked(
                mockHostDataContextLoader.loadDataForHost,
            ).mockResolvedValue(error('account-not-found'));

            const dispatcher = actorDispatcher(
                mockHostDataContextLoader,
                mockAccountService,
                mockAccountMoveService,
            );
            const result = await dispatcher(actorCtx, 'testuser');

            expect(result).toBeNull();
        });

        it('returns null when multiple users are found for the site', async () => {
            vi.mocked(
                mockHostDataContextLoader.loadDataForHost,
            ).mockResolvedValue(error('multiple-users-for-site'));

            const dispatcher = actorDispatcher(
                mockHostDataContextLoader,
                mockAccountService,
                mockAccountMoveService,
            );
            const result = await dispatcher(actorCtx, 'testuser');

            expect(result).toBeNull();
        });
    });

    describe('keypairDispatcher', () => {
        const mockHostDataContextLoaderForKeypair = {
            loadDataForHost: vi.fn(),
        } as unknown as HostDataContextLoader;

        const mockAccountServiceForKeypair = {
            getKeyPair: vi.fn(),
        } as unknown as AccountService;

        const mockAccountForKeypair: Account = {
            id: 1,
            uuid: 'test-uuid',
            username: 'testuser',
            name: 'Test User',
            bio: 'Test bio',
            url: new URL('https://example.com/user/testuser'),
            avatarUrl: new URL('https://example.com/avatar.jpg'),
            bannerImageUrl: new URL('https://example.com/banner.jpg'),
            apId: new URL('https://example.com/user/testuser'),
            apInbox: new URL('https://example.com/user/testuser/inbox'),
            apOutbox: new URL('https://example.com/user/testuser/outbox'),
            apFollowing: new URL('https://example.com/user/testuser/following'),
            apFollowers: new URL('https://example.com/user/testuser/followers'),
            apLiked: new URL('https://example.com/user/testuser/liked'),
            isInternal: true,
            customFields: null,
            webfingerHost: null,
        } as Account;

        let keypairCtx: FedifyContext;

        beforeEach(() => {
            keypairCtx = {
                data: {
                    logger: {
                        error: vi.fn(),
                    },
                },
                host: 'example.com',
            } as unknown as FedifyContext;
        });

        it('returns empty array when site is not found', async () => {
            vi.mocked(
                mockHostDataContextLoaderForKeypair.loadDataForHost,
            ).mockResolvedValue(error('site-not-found'));

            const dispatcher = keypairDispatcher(
                mockAccountServiceForKeypair,
                mockHostDataContextLoaderForKeypair,
            );
            const result = await dispatcher(keypairCtx, 'testuser');

            expect(result).toEqual([]);
        });

        it('returns empty array when account is not found', async () => {
            vi.mocked(
                mockHostDataContextLoaderForKeypair.loadDataForHost,
            ).mockResolvedValue(error('account-not-found'));

            const dispatcher = keypairDispatcher(
                mockAccountServiceForKeypair,
                mockHostDataContextLoaderForKeypair,
            );
            const result = await dispatcher(keypairCtx, 'testuser');

            expect(result).toEqual([]);
        });

        it('returns empty array when multiple users are found for the site', async () => {
            vi.mocked(
                mockHostDataContextLoaderForKeypair.loadDataForHost,
            ).mockResolvedValue(error('multiple-users-for-site'));

            const dispatcher = keypairDispatcher(
                mockAccountServiceForKeypair,
                mockHostDataContextLoaderForKeypair,
            );
            const result = await dispatcher(keypairCtx, 'testuser');

            expect(result).toEqual([]);
        });

        it('returns empty array when key pair is not found', async () => {
            vi.mocked(
                mockHostDataContextLoaderForKeypair.loadDataForHost,
            ).mockResolvedValue(
                ok({
                    site: mockSite,
                    account: mockAccountForKeypair,
                }),
            );
            vi.mocked(
                mockAccountServiceForKeypair.getKeyPair,
            ).mockResolvedValue(error('key-pair-not-found'));

            const dispatcher = keypairDispatcher(
                mockAccountServiceForKeypair,
                mockHostDataContextLoaderForKeypair,
            );
            const result = await dispatcher(keypairCtx, 'testuser');

            expect(result).toEqual([]);
        });

        it('returns empty array when parsing keypair throws an error', async () => {
            vi.mocked(
                mockHostDataContextLoaderForKeypair.loadDataForHost,
            ).mockResolvedValue(
                ok({
                    site: mockSite,
                    account: mockAccountForKeypair,
                }),
            );
            vi.mocked(
                mockAccountServiceForKeypair.getKeyPair,
            ).mockResolvedValue(
                ok({
                    publicKey: 'invalid-json',
                    privateKey: 'invalid-json',
                }),
            );

            const dispatcher = keypairDispatcher(
                mockAccountServiceForKeypair,
                mockHostDataContextLoaderForKeypair,
            );
            const result = await dispatcher(keypairCtx, 'testuser');

            expect(result).toEqual([]);
        });

        it('returns keypair when host data and keys are found', async () => {
            const keyPair = await generateTestCryptoKeyPair();
            const publicKeyJwk = JSON.stringify(
                await exportJwk(keyPair.publicKey),
            );
            const privateKeyJwk = JSON.stringify(
                await exportJwk(keyPair.privateKey),
            );

            vi.mocked(
                mockHostDataContextLoaderForKeypair.loadDataForHost,
            ).mockResolvedValue(
                ok({
                    site: mockSite,
                    account: mockAccountForKeypair,
                }),
            );
            vi.mocked(
                mockAccountServiceForKeypair.getKeyPair,
            ).mockResolvedValue(
                ok({
                    publicKey: publicKeyJwk,
                    privateKey: privateKeyJwk,
                }),
            );

            const dispatcher = keypairDispatcher(
                mockAccountServiceForKeypair,
                mockHostDataContextLoaderForKeypair,
            );
            const result = await dispatcher(keypairCtx, 'testuser');

            expect(result).toHaveLength(1);
            expect(result[0].publicKey).toBeInstanceOf(CryptoKey);
            expect(result[0].privateKey).toBeInstanceOf(CryptoKey);
        });
    });

    describe('createFollowersDispatcher', () => {
        const mockHostDataContextLoaderForFollowers = {
            loadDataForHost: vi.fn(),
        } as unknown as HostDataContextLoader;

        const mockFollowersService = {
            getFollowers: vi.fn(),
        } as unknown as FollowersService;

        const mockAccountForFollowers: Account = {
            id: 1,
            uuid: 'test-uuid',
            username: 'testuser',
            name: 'Test User',
            bio: 'Test bio',
            url: new URL('https://example.com/user/testuser'),
            avatarUrl: null,
            bannerImageUrl: null,
            apId: new URL('https://example.com/user/testuser'),
            apInbox: new URL('https://example.com/user/testuser/inbox'),
            apOutbox: new URL('https://example.com/user/testuser/outbox'),
            apFollowing: new URL('https://example.com/user/testuser/following'),
            apFollowers: new URL('https://example.com/user/testuser/followers'),
            apLiked: new URL('https://example.com/user/testuser/liked'),
            isInternal: true,
            customFields: null,
            webfingerHost: null,
        } as Account;

        let followersCtx: FedifyContext;

        beforeEach(() => {
            followersCtx = {
                data: {
                    logger: {
                        info: vi.fn(),
                        error: vi.fn(),
                    },
                },
                host: 'example.com',
            } as unknown as FedifyContext;
        });

        it('returns followers', async () => {
            const mockFollowers = [
                {
                    id: new URL('https://remote.com/user/follower1'),
                    inboxId: new URL('https://remote.com/user/follower1/inbox'),
                    endpoints: { sharedInbox: null },
                },
            ];

            vi.mocked(
                mockHostDataContextLoaderForFollowers.loadDataForHost,
            ).mockResolvedValue(
                ok({
                    site: mockSite,
                    account: mockAccountForFollowers,
                }),
            );
            vi.mocked(mockFollowersService.getFollowers).mockResolvedValue(
                mockFollowers,
            );

            const dispatcher = createFollowersDispatcher(
                mockFollowersService,
                mockHostDataContextLoaderForFollowers,
            );
            const result = await dispatcher(followersCtx, 'testuser');

            expect(result).toEqual({ items: mockFollowers });
            expect(mockFollowersService.getFollowers).toHaveBeenCalledWith(1);
        });

        it('throws error when site is not found', async () => {
            vi.mocked(
                mockHostDataContextLoaderForFollowers.loadDataForHost,
            ).mockResolvedValue(error('site-not-found'));

            const dispatcher = createFollowersDispatcher(
                mockFollowersService,
                mockHostDataContextLoaderForFollowers,
            );

            await expect(dispatcher(followersCtx, 'testuser')).rejects.toThrow(
                'Site not found for host: example.com',
            );
        });

        it('throws error when account is not found', async () => {
            vi.mocked(
                mockHostDataContextLoaderForFollowers.loadDataForHost,
            ).mockResolvedValue(error('account-not-found'));

            const dispatcher = createFollowersDispatcher(
                mockFollowersService,
                mockHostDataContextLoaderForFollowers,
            );

            await expect(dispatcher(followersCtx, 'testuser')).rejects.toThrow(
                'Account not found for host: example.com',
            );
        });

        it('throws error when multiple users are found for the site', async () => {
            vi.mocked(
                mockHostDataContextLoaderForFollowers.loadDataForHost,
            ).mockResolvedValue(error('multiple-users-for-site'));

            const dispatcher = createFollowersDispatcher(
                mockFollowersService,
                mockHostDataContextLoaderForFollowers,
            );

            await expect(dispatcher(followersCtx, 'testuser')).rejects.toThrow(
                'Multiple users found for host: example.com',
            );
        });
    });

    describe('createFollowingDispatcher', () => {
        const mockHostDataContextLoaderForFollowing = {
            loadDataForHost: vi.fn(),
        } as unknown as HostDataContextLoader;

        const mockAccountServiceForFollowing = {
            getFollowingAccounts: vi.fn(),
            getFollowingAccountsCount: vi.fn(),
        } as unknown as AccountService;

        const mockAccountForFollowing: Account = {
            id: 1,
            uuid: 'test-uuid',
            username: 'testuser',
            name: 'Test User',
            bio: 'Test bio',
            url: new URL('https://example.com/user/testuser'),
            avatarUrl: null,
            bannerImageUrl: null,
            apId: new URL('https://example.com/user/testuser'),
            apInbox: new URL('https://example.com/user/testuser/inbox'),
            apOutbox: new URL('https://example.com/user/testuser/outbox'),
            apFollowing: new URL('https://example.com/user/testuser/following'),
            apFollowers: new URL('https://example.com/user/testuser/followers'),
            apLiked: new URL('https://example.com/user/testuser/liked'),
            isInternal: true,
            customFields: null,
            webfingerHost: null,
        } as Account;

        let followingCtx: FedifyRequestContext;

        beforeEach(() => {
            followingCtx = {
                data: {
                    logger: {
                        debug: vi.fn(),
                        info: vi.fn(),
                        error: vi.fn(),
                    },
                },
                host: 'example.com',
                request: {
                    headers: {
                        get: vi.fn().mockReturnValue('example.com'),
                    },
                },
            } as unknown as FedifyRequestContext;
        });

        it('returns following accounts', async () => {
            const mockFollowing = [
                { ap_id: 'https://remote.com/user/following1' },
                { ap_id: 'https://remote.com/user/following2' },
            ] as unknown as AccountType[];

            vi.mocked(
                mockHostDataContextLoaderForFollowing.loadDataForHost,
            ).mockResolvedValue(
                ok({
                    site: mockSite,
                    account: mockAccountForFollowing,
                }),
            );
            vi.mocked(
                mockAccountServiceForFollowing.getFollowingAccounts,
            ).mockResolvedValue(mockFollowing);
            vi.mocked(
                mockAccountServiceForFollowing.getFollowingAccountsCount,
            ).mockResolvedValue(2);

            const dispatcher = createFollowingDispatcher(
                mockAccountServiceForFollowing,
                mockHostDataContextLoaderForFollowing,
            );
            const result = await dispatcher(followingCtx, 'testuser', '0');

            expect(result.items).toHaveLength(2);
            expect(result.items[0].href).toBe(
                'https://remote.com/user/following1',
            );
            expect(result.items[1].href).toBe(
                'https://remote.com/user/following2',
            );
        });

        it('throws error when site is not found', async () => {
            vi.mocked(
                mockHostDataContextLoaderForFollowing.loadDataForHost,
            ).mockResolvedValue(error('site-not-found'));

            const dispatcher = createFollowingDispatcher(
                mockAccountServiceForFollowing,
                mockHostDataContextLoaderForFollowing,
            );

            await expect(
                dispatcher(followingCtx, 'testuser', '0'),
            ).rejects.toThrow('Site not found for host: example.com');
        });

        it('throws error when account is not found', async () => {
            vi.mocked(
                mockHostDataContextLoaderForFollowing.loadDataForHost,
            ).mockResolvedValue(error('account-not-found'));

            const dispatcher = createFollowingDispatcher(
                mockAccountServiceForFollowing,
                mockHostDataContextLoaderForFollowing,
            );

            await expect(
                dispatcher(followingCtx, 'testuser', '0'),
            ).rejects.toThrow('Account not found for host: example.com');
        });

        it('throws error when multiple users are found for the site', async () => {
            vi.mocked(
                mockHostDataContextLoaderForFollowing.loadDataForHost,
            ).mockResolvedValue(error('multiple-users-for-site'));

            const dispatcher = createFollowingDispatcher(
                mockAccountServiceForFollowing,
                mockHostDataContextLoaderForFollowing,
            );

            await expect(
                dispatcher(followingCtx, 'testuser', '0'),
            ).rejects.toThrow('Multiple users found for host: example.com');
        });
    });

    describe('createFollowersCounter', () => {
        const mockHostDataContextLoaderForFollowersCounter = {
            loadDataForHost: vi.fn(),
        } as unknown as HostDataContextLoader;

        const mockAccountServiceForFollowersCounter = {
            getFollowerAccountsCount: vi.fn(),
        } as unknown as AccountService;

        const mockAccountForFollowersCounter: Account = {
            id: 1,
            uuid: 'test-uuid',
            username: 'testuser',
            name: 'Test User',
            bio: 'Test bio',
            url: new URL('https://example.com/user/testuser'),
            avatarUrl: null,
            bannerImageUrl: null,
            apId: new URL('https://example.com/user/testuser'),
            apInbox: new URL('https://example.com/user/testuser/inbox'),
            apOutbox: new URL('https://example.com/user/testuser/outbox'),
            apFollowing: new URL('https://example.com/user/testuser/following'),
            apFollowers: new URL('https://example.com/user/testuser/followers'),
            apLiked: new URL('https://example.com/user/testuser/liked'),
            isInternal: true,
            customFields: null,
            webfingerHost: null,
        } as Account;

        let followersCounterCtx: FedifyRequestContext;

        beforeEach(() => {
            followersCounterCtx = {
                data: {
                    logger: {
                        info: vi.fn(),
                        error: vi.fn(),
                    },
                },
                host: 'example.com',
            } as unknown as FedifyRequestContext;
        });

        it('returns follower count', async () => {
            vi.mocked(
                mockHostDataContextLoaderForFollowersCounter.loadDataForHost,
            ).mockResolvedValue(
                ok({
                    site: mockSite,
                    account: mockAccountForFollowersCounter,
                }),
            );
            vi.mocked(
                mockAccountServiceForFollowersCounter.getFollowerAccountsCount,
            ).mockResolvedValue(10);

            const counter = createFollowersCounter(
                mockAccountServiceForFollowersCounter,
                mockHostDataContextLoaderForFollowersCounter,
            );
            const result = await counter(followersCounterCtx, 'testuser');

            expect(result).toBe(10);
            expect(
                mockAccountServiceForFollowersCounter.getFollowerAccountsCount,
            ).toHaveBeenCalledWith(1);
        });

        it('throws error when site is not found', async () => {
            vi.mocked(
                mockHostDataContextLoaderForFollowersCounter.loadDataForHost,
            ).mockResolvedValue(error('site-not-found'));

            const counter = createFollowersCounter(
                mockAccountServiceForFollowersCounter,
                mockHostDataContextLoaderForFollowersCounter,
            );

            await expect(
                counter(followersCounterCtx, 'testuser'),
            ).rejects.toThrow('Site not found for host: example.com');
        });

        it('throws error when account is not found', async () => {
            vi.mocked(
                mockHostDataContextLoaderForFollowersCounter.loadDataForHost,
            ).mockResolvedValue(error('account-not-found'));

            const counter = createFollowersCounter(
                mockAccountServiceForFollowersCounter,
                mockHostDataContextLoaderForFollowersCounter,
            );

            await expect(
                counter(followersCounterCtx, 'testuser'),
            ).rejects.toThrow('Account not found for host: example.com');
        });

        it('throws error when multiple users are found for the site', async () => {
            vi.mocked(
                mockHostDataContextLoaderForFollowersCounter.loadDataForHost,
            ).mockResolvedValue(error('multiple-users-for-site'));

            const counter = createFollowersCounter(
                mockAccountServiceForFollowersCounter,
                mockHostDataContextLoaderForFollowersCounter,
            );

            await expect(
                counter(followersCounterCtx, 'testuser'),
            ).rejects.toThrow('Multiple users found for host: example.com');
        });
    });

    describe('createFollowingCounter', () => {
        const mockHostDataContextLoaderForFollowingCounter = {
            loadDataForHost: vi.fn(),
        } as unknown as HostDataContextLoader;

        const mockAccountServiceForFollowingCounter = {
            getFollowingAccountsCount: vi.fn(),
        } as unknown as AccountService;

        const mockAccountForFollowingCounter: Account = {
            id: 1,
            uuid: 'test-uuid',
            username: 'testuser',
            name: 'Test User',
            bio: 'Test bio',
            url: new URL('https://example.com/user/testuser'),
            avatarUrl: null,
            bannerImageUrl: null,
            apId: new URL('https://example.com/user/testuser'),
            apInbox: new URL('https://example.com/user/testuser/inbox'),
            apOutbox: new URL('https://example.com/user/testuser/outbox'),
            apFollowing: new URL('https://example.com/user/testuser/following'),
            apFollowers: new URL('https://example.com/user/testuser/followers'),
            apLiked: new URL('https://example.com/user/testuser/liked'),
            isInternal: true,
            customFields: null,
            webfingerHost: null,
        } as Account;

        let followingCounterCtx: FedifyRequestContext;

        beforeEach(() => {
            followingCounterCtx = {
                data: {
                    logger: {
                        info: vi.fn(),
                        error: vi.fn(),
                    },
                },
                host: 'example.com',
            } as unknown as FedifyRequestContext;
        });

        it('returns following count', async () => {
            vi.mocked(
                mockHostDataContextLoaderForFollowingCounter.loadDataForHost,
            ).mockResolvedValue(
                ok({
                    site: mockSite,
                    account: mockAccountForFollowingCounter,
                }),
            );
            vi.mocked(
                mockAccountServiceForFollowingCounter.getFollowingAccountsCount,
            ).mockResolvedValue(25);

            const counter = createFollowingCounter(
                mockAccountServiceForFollowingCounter,
                mockHostDataContextLoaderForFollowingCounter,
            );
            const result = await counter(followingCounterCtx, 'testuser');

            expect(result).toBe(25);
            expect(
                mockAccountServiceForFollowingCounter.getFollowingAccountsCount,
            ).toHaveBeenCalledWith(1);
        });

        it('throws error when site is not found', async () => {
            vi.mocked(
                mockHostDataContextLoaderForFollowingCounter.loadDataForHost,
            ).mockResolvedValue(error('site-not-found'));

            const counter = createFollowingCounter(
                mockAccountServiceForFollowingCounter,
                mockHostDataContextLoaderForFollowingCounter,
            );

            await expect(
                counter(followingCounterCtx, 'testuser'),
            ).rejects.toThrow('Site not found for host: example.com');
        });

        it('throws error when account is not found', async () => {
            vi.mocked(
                mockHostDataContextLoaderForFollowingCounter.loadDataForHost,
            ).mockResolvedValue(error('account-not-found'));

            const counter = createFollowingCounter(
                mockAccountServiceForFollowingCounter,
                mockHostDataContextLoaderForFollowingCounter,
            );

            await expect(
                counter(followingCounterCtx, 'testuser'),
            ).rejects.toThrow('Account not found for host: example.com');
        });

        it('throws error when multiple users are found for the site', async () => {
            vi.mocked(
                mockHostDataContextLoaderForFollowingCounter.loadDataForHost,
            ).mockResolvedValue(error('multiple-users-for-site'));

            const counter = createFollowingCounter(
                mockAccountServiceForFollowingCounter,
                mockHostDataContextLoaderForFollowingCounter,
            );

            await expect(
                counter(followingCounterCtx, 'testuser'),
            ).rejects.toThrow('Multiple users found for host: example.com');
        });
    });

    describe('createUndoHandler', () => {
        let mockAccountService: AccountService;
        let mockPostRepository: KnexPostRepository;
        let mockPostService: PostService;
        let undoCtx: FedifyContext;
        let mockGlobalDb: {
            get: ReturnType<typeof vi.fn>;
            set: ReturnType<typeof vi.fn>;
        };

        const ghostUserUrl = new URL(
            'https://ghost.example/.ghost/activitypub/users/index',
        );
        const aliceUrl = new URL('https://remote.example/users/alice');
        const bobUrl = new URL('https://remote.example/users/bob');
        const otherActorUrl = new URL('https://other.example/users/other');
        const postUrl = new URL(
            'https://ghost.example/.ghost/activitypub/post/abc',
        );

        beforeEach(() => {
            mockGlobalDb = { get: vi.fn(), set: vi.fn() };

            mockAccountService = {
                getAccountByApId: vi.fn(),
                getByApId: vi.fn(),
                recordAccountUnfollow: vi.fn(),
            } as unknown as AccountService;

            mockPostService = {
                getByApId: vi.fn(),
            } as unknown as PostService;

            mockPostRepository = {
                save: vi.fn(),
            } as unknown as KnexPostRepository;

            undoCtx = {
                data: {
                    logger: { info: vi.fn(), debug: vi.fn(), error: vi.fn() },
                    globaldb: mockGlobalDb,
                },
            } as unknown as FedifyContext;
        });

        describe('Undo(Follow)', () => {
            it('records unfollow', async () => {
                vi.mocked(
                    mockAccountService.getAccountByApId,
                ).mockImplementation(async (apId: string) => {
                    if (apId === aliceUrl.href) {
                        return { id: 10 } as AccountType;
                    }
                    if (apId === ghostUserUrl.href) {
                        return { id: 1 } as AccountType;
                    }
                    return null;
                });

                const follow = new Follow({
                    id: new URL('https://remote.example/follows/42'),
                    actor: aliceUrl,
                    object: ghostUserUrl,
                });
                const undo = new Undo({
                    id: new URL('https://remote.example/undo/1'),
                    actor: aliceUrl,
                    object: follow,
                });

                const handler = createUndoHandler(
                    mockAccountService,
                    mockPostRepository,
                    mockPostService,
                );
                await handler(undoCtx, undo);

                expect(
                    mockAccountService.recordAccountUnfollow,
                ).toHaveBeenCalledWith({ id: 1 }, { id: 10 });
            });

            it('ignores the Undo when the Follow actor differs from the Undo actor', async () => {
                const follow = new Follow({
                    id: new URL('https://remote.example/follows/42'),
                    actor: aliceUrl,
                    object: ghostUserUrl,
                });
                const undo = new Undo({
                    id: new URL('https://other.example/activities/1'),
                    actor: otherActorUrl,
                    object: follow,
                });

                const handler = createUndoHandler(
                    mockAccountService,
                    mockPostRepository,
                    mockPostService,
                );
                await handler(undoCtx, undo);

                expect(
                    mockAccountService.getAccountByApId,
                ).not.toHaveBeenCalled();
                expect(
                    mockAccountService.recordAccountUnfollow,
                ).not.toHaveBeenCalled();
            });
        });

        describe('Undo(Announce)', () => {
            it('removes reposted post', async () => {
                const senderAccount = { id: 20 } as unknown as Account;
                vi.mocked(mockAccountService.getByApId).mockResolvedValue(
                    senderAccount,
                );

                const mockRepostedPost = { removeRepost: vi.fn() };
                vi.mocked(mockPostService.getByApId).mockResolvedValue(
                    ok(mockRepostedPost as unknown as Post),
                );

                const announce = new Announce({
                    id: new URL('https://remote.example/announces/7'),
                    actor: new Person({ id: bobUrl }),
                    object: postUrl,
                });
                const undo = new Undo({
                    id: new URL('https://remote.example/undo/2'),
                    actor: bobUrl,
                    object: announce,
                });

                const handler = createUndoHandler(
                    mockAccountService,
                    mockPostRepository,
                    mockPostService,
                );
                await handler(undoCtx, undo);

                expect(mockRepostedPost.removeRepost).toHaveBeenCalledWith(
                    senderAccount,
                );
                expect(mockPostRepository.save).toHaveBeenCalledWith(
                    mockRepostedPost,
                );
            });

            it('ignores the Undo when the Announce actor differs from the Undo actor', async () => {
                const announce = new Announce({
                    id: new URL('https://remote.example/announces/7'),
                    actor: new Person({ id: bobUrl }),
                    object: postUrl,
                });
                const undo = new Undo({
                    id: new URL('https://other.example/activities/2'),
                    actor: otherActorUrl,
                    object: announce,
                });

                const handler = createUndoHandler(
                    mockAccountService,
                    mockPostRepository,
                    mockPostService,
                );
                await handler(undoCtx, undo);

                expect(mockAccountService.getByApId).not.toHaveBeenCalled();
                expect(mockPostService.getByApId).not.toHaveBeenCalled();
                expect(mockPostRepository.save).not.toHaveBeenCalled();
            });
        });
    });

    describe('createAcceptHandler', () => {
        let mockAccountService: AccountService;
        let mockModerationService: ModerationService;
        let acceptCtx: FedifyContext;
        let storedObjects: Map<string, unknown>;

        const ghostUserUrl = new URL(
            'https://ghost.example/.ghost/activitypub/users/index',
        );
        const aliceUrl = new URL('https://remote.example/users/alice');
        const otherActorUrl = new URL('https://other.example/users/other');
        const sentFollowId = new URL(
            'https://ghost.example/.ghost/activitypub/follow/sent',
        );
        const localAccount = { id: 1, isInternal: true } as Account;
        const aliceAccount = { id: 10, apId: aliceUrl } as Account;
        const otherActorAccount = { id: 20, apId: otherActorUrl } as Account;

        const storeFollow = async (follow: Follow) => {
            storedObjects.set(follow.id!.href, await follow.toJsonLd());
        };

        const acceptFrom = (actorUrl: URL, followId: URL) =>
            new Accept({
                id: new URL(`${actorUrl.origin}/accepts/1`),
                actor: new Person({ id: actorUrl }),
                object: new Follow({
                    id: followId,
                    actor: ghostUserUrl,
                    object: actorUrl,
                }),
            });

        beforeEach(() => {
            storedObjects = new Map();

            mockAccountService = {
                getByApId: vi.fn(async (apId: URL) =>
                    apId.href === ghostUserUrl.href ? localAccount : null,
                ),
                ensureByApId: vi.fn(async (apId: URL) =>
                    ok(
                        apId.href === aliceUrl.href
                            ? aliceAccount
                            : otherActorAccount,
                    ),
                ),
                followAccount: vi.fn(),
            } as unknown as AccountService;

            mockModerationService = {
                canInteractWithAccount: vi.fn().mockResolvedValue(true),
            } as unknown as ModerationService;

            acceptCtx = {
                parseUri: (uri: URL | null) =>
                    uri?.href.startsWith(
                        'https://ghost.example/.ghost/activitypub/follow/',
                    )
                        ? { type: 'object', class: Follow }
                        : null,
                data: {
                    logger: { info: vi.fn(), debug: vi.fn(), error: vi.fn() },
                    globaldb: {
                        get: vi.fn(async ([key]: [string]) =>
                            storedObjects.get(key),
                        ),
                        set: vi.fn(),
                    },
                },
            } as unknown as FedifyContext;
        });

        it('records the follow when the Accept is for a Follow we sent to the sender', async () => {
            await storeFollow(
                new Follow({
                    id: sentFollowId,
                    actor: ghostUserUrl,
                    object: aliceUrl,
                }),
            );

            const handler = createAcceptHandler(
                mockAccountService,
                mockModerationService,
            );
            await handler(acceptCtx, acceptFrom(aliceUrl, sentFollowId));

            expect(mockAccountService.followAccount).toHaveBeenCalledWith(
                localAccount,
                aliceAccount,
            );
        });

        it('ignores an Accept of a Follow we never sent', async () => {
            const handler = createAcceptHandler(
                mockAccountService,
                mockModerationService,
            );
            await handler(
                acceptCtx,
                acceptFrom(
                    otherActorUrl,
                    new URL(
                        'https://ghost.example/.ghost/activitypub/follow/forged',
                    ),
                ),
            );
            await handler(
                acceptCtx,
                acceptFrom(
                    otherActorUrl,
                    new URL('https://other.example/follows/forged'),
                ),
            );

            expect(mockAccountService.followAccount).not.toHaveBeenCalled();
        });

        it('ignores an Accept from an actor other than the one we followed', async () => {
            await storeFollow(
                new Follow({
                    id: sentFollowId,
                    actor: ghostUserUrl,
                    object: aliceUrl,
                }),
            );

            const handler = createAcceptHandler(
                mockAccountService,
                mockModerationService,
            );
            await handler(acceptCtx, acceptFrom(otherActorUrl, sentFollowId));

            expect(mockAccountService.followAccount).not.toHaveBeenCalled();
        });

        it('ignores an Accept of a Follow whose actor is not a local account', async () => {
            await storeFollow(
                new Follow({
                    id: sentFollowId,
                    actor: new URL('https://remote.example/users/bob'),
                    object: aliceUrl,
                }),
            );

            const handler = createAcceptHandler(
                mockAccountService,
                mockModerationService,
            );
            await handler(acceptCtx, acceptFrom(aliceUrl, sentFollowId));

            expect(mockAccountService.followAccount).not.toHaveBeenCalled();
        });

        it('ignores an Accept from an account we have blocked', async () => {
            await storeFollow(
                new Follow({
                    id: sentFollowId,
                    actor: ghostUserUrl,
                    object: aliceUrl,
                }),
            );
            vi.mocked(
                mockModerationService.canInteractWithAccount,
            ).mockResolvedValue(false);

            const handler = createAcceptHandler(
                mockAccountService,
                mockModerationService,
            );
            await handler(acceptCtx, acceptFrom(aliceUrl, sentFollowId));

            expect(
                mockModerationService.canInteractWithAccount,
            ).toHaveBeenCalledWith(aliceAccount.id, localAccount.id);
            expect(mockAccountService.followAccount).not.toHaveBeenCalled();
        });
    });
});
