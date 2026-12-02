import { beforeEach, describe, expect, it, vi } from 'vitest';

import EventEmitter from 'node:events';

import { Create, Delete, Follow, Reject } from '@fedify/vocab';

import { AccountEntity } from '@/account/account.entity';
import type { AccountService } from '@/account/account.service';
import { AccountBlockedEvent, AccountUpdatedEvent } from '@/account/events';
import type { FedifyContextFactory } from '@/activitypub/fedify-context.factory';
import { FediverseBridge } from '@/activitypub/fediverse-bridge';
import type { FedifyContext } from '@/app';
import type { KnexRelaySharingRepository } from '@/integration/relay-sharing.repository.knex';
import { RelaySharingService } from '@/integration/relay-sharing.service';
import { Audience, Post, PostType } from '@/post/post.entity';
import type { KnexPostRepository } from '@/post/post.repository.knex';
import { PostCreatedEvent } from '@/post/post-created.event';
import { PostDeletedEvent } from '@/post/post-deleted.event';
import { PostUpdatedEvent } from '@/post/post-updated.event';
import { mockGetObjectUri } from '@/test/fedify-context-test-helpers';

// Keeps relay sharing in memory, like the database would
class InMemoryRelaySharingRepository {
    readonly accountIds = new Set<number>();
    readonly postIds = new Set<number>();

    async isEnabled(accountId: number) {
        return this.accountIds.has(accountId);
    }

    async enable(accountId: number) {
        this.accountIds.add(accountId);
    }

    async disable(accountId: number) {
        this.accountIds.delete(accountId);
    }

    async isPostShared(postId: number) {
        return this.postIds.has(postId);
    }

    async addSharedPost(postId: number) {
        this.postIds.add(postId);
    }
}

const createRelaySharingService = (
    relayInboxes: URL[],
    repository = new InMemoryRelaySharingRepository(),
) =>
    new RelaySharingService(
        repository as unknown as KnexRelaySharingRepository,
        relayInboxes,
    );

const nextTick = () => new Promise((resolve) => process.nextTick(resolve));

vi.mock('node:crypto', async (importOriginal) => {
    const actual = await importOriginal<typeof import('node:crypto')>();
    return {
        ...actual,
        randomUUID: vi.fn(() => 'cb1e7e92-5560-4ceb-9272-7e9d0e2a7da4'),
    };
});

describe('FediverseBridge', () => {
    let events: EventEmitter;
    let accountService: AccountService;
    let postRepository: KnexPostRepository;
    let context: FedifyContext;
    let fedifyContextFactory: FedifyContextFactory;
    let bridge: FediverseBridge;

    beforeEach(() => {
        events = new EventEmitter();
        accountService = {
            getAccountById: vi.fn(),
        } as unknown as AccountService;
        postRepository = {
            getById: vi.fn(),
        } as unknown as KnexPostRepository;
        context = {
            getObjectUri: mockGetObjectUri(),
            async sendActivity() {},
            data: {
                globaldb: {
                    set: vi.fn(),
                },
                db: {
                    get: vi.fn().mockResolvedValue([]),
                    set: vi.fn().mockResolvedValue(undefined),
                },
            },
        } as unknown as FedifyContext;
        fedifyContextFactory = {
            getFedifyContext() {
                return context;
            },
        } as FedifyContextFactory;
        bridge = new FediverseBridge(
            events,
            fedifyContextFactory,
            accountService,
            postRepository,
            createRelaySharingService([]),
        );
    });

    it('Sends delete activities on the PostDeletedEvent', async () => {
        await bridge.init();

        const sendActivity = vi.spyOn(context, 'sendActivity');

        const author = {
            id: 123,
            username: 'index',
            apId: new URL('https://author.com/user/123'),
            apFollowers: new URL('https://author.com/user/123/followers'),
            isInternal: true,
        } as AccountEntity;

        vi.mocked(accountService.getAccountById).mockResolvedValue(author);

        const event = new PostDeletedEvent(
            456,
            'https://author.com/post/123',
            123,
            'https://author.com/user/123',
            'https://author.com/user/123/followers',
            'index',
            true,
        );
        events.emit(PostDeletedEvent.getName(), event);

        await nextTick();

        expect(accountService.getAccountById).toHaveBeenCalledWith(123);

        const sendActivityCall = sendActivity.mock.lastCall;
        expect(sendActivityCall).toBeDefined();
        expect(sendActivityCall![0]).toMatchObject({
            username: 'index',
        });
        expect(sendActivityCall![1]).toBe('followers');

        expect(context.data.globaldb.set).toHaveBeenCalledOnce();
    });

    it('Does not send delete activities on the PostDeletedEvent for external accounts', async () => {
        await bridge.init();

        const sendActivity = vi.spyOn(context, 'sendActivity');

        const event = new PostDeletedEvent(
            456,
            'https://author.com/post/123',
            123,
            'https://author.com/user/123',
            'https://author.com/user/123/followers',
            'index',
            false,
        );
        events.emit(PostDeletedEvent.getName(), event);

        await nextTick();

        expect(accountService.getAccountById).not.toHaveBeenCalled();
        expect(sendActivity.mock.lastCall).not.toBeDefined();
        expect(context.data.globaldb.set).not.toHaveBeenCalledOnce();
    });

    it('Sends reject activity to blocked account on the AccountBlockedEvent', async () => {
        // Setup account repository
        const blockerAccount = {
            id: 123,
            username: 'blocker',
            apId: new URL('https://blocker.com/user/123'),
            apInbox: new URL('https://blocker.com/inbox'),
            isInternal: false,
        } as AccountEntity;

        const blockedAccount = {
            id: 456,
            username: 'blocked',
            apId: new URL('https://blocked.com/user/456'),
            apInbox: new URL('https://blocked.com/inbox'),
            isInternal: false,
        } as AccountEntity;

        vi.mocked(accountService.getAccountById).mockImplementation((id) => {
            if (id === blockerAccount.id) {
                return Promise.resolve(blockerAccount);
            }

            if (id === blockedAccount.id) {
                return Promise.resolve(blockedAccount);
            }

            return Promise.resolve(null);
        });

        // Initialize bridge and emit event
        const bridge = new FediverseBridge(
            events,
            fedifyContextFactory,
            accountService,
            postRepository,
            createRelaySharingService([]),
        );
        await bridge.init();

        const sendActivity = vi.spyOn(context, 'sendActivity');

        const event = new AccountBlockedEvent(
            blockedAccount.id,
            blockerAccount.id,
        );

        events.emit(AccountBlockedEvent.getName(), event);

        // Wait for the event to be processed
        await nextTick();

        // Assert that the activity was sent with the correct parameters
        const sendActivityMockCall = sendActivity.mock.lastCall;
        expect(sendActivityMockCall).toBeDefined();
        expect(sendActivityMockCall!.length).toBe(3);

        expect(sendActivityMockCall![0]).toMatchObject({
            username: 'blocker',
        });

        // Assert that the activity was sent to the correct account
        expect(sendActivityMockCall![1]).toMatchObject({
            id: blockedAccount.apId,
            inboxId: blockedAccount.apInbox,
        });

        // Assert that the activity is a rejection of a follow activity
        expect(sendActivityMockCall![2]).toBeInstanceOf(Reject);
        expect(sendActivityMockCall![2].actorId).toBe(blockerAccount.apId);

        const rejectedFollow = await sendActivityMockCall![2].getObject();
        expect(rejectedFollow).toBeInstanceOf(Follow);

        const followJsonLd = (await rejectedFollow!.toJsonLd()) as {
            actor: string;
            object: string;
        };
        expect(followJsonLd.actor).toBe(blockedAccount.apId.toString());
        expect(followJsonLd.object).toBe(blockerAccount.apId.toString());

        // Assert that the activity was saved to the database
        expect(context.data.globaldb.set).toHaveBeenCalledOnce();
    });

    it('Does not send a reject activity to blocked account on the AccountBlockedEvent if the blocked account is internal', async () => {
        // Setup account repository
        const blockerAccount = {
            id: 123,
            username: 'blocker',
            apId: new URL('https://blocker.com/user/123'),
            apInbox: new URL('https://blocker.com/inbox'),
            isInternal: true,
        } as AccountEntity;

        const blockedAccount = {
            id: 456,
            username: 'blocked',
            apId: new URL('https://blocked.com/user/456'),
            apInbox: new URL('https://blocked.com/inbox'),
            isInternal: true,
        } as AccountEntity;

        vi.mocked(accountService.getAccountById).mockImplementation((id) => {
            if (id === blockerAccount.id) {
                return Promise.resolve(blockerAccount);
            }

            if (id === blockedAccount.id) {
                return Promise.resolve(blockedAccount);
            }

            return Promise.resolve(null);
        });

        // Initialize bridge and emit event
        const bridge = new FediverseBridge(
            events,
            fedifyContextFactory,
            accountService,
            postRepository,
            createRelaySharingService([]),
        );
        await bridge.init();

        const sendActivity = vi.spyOn(context, 'sendActivity');

        const event = new AccountBlockedEvent(
            blockedAccount.id,
            blockerAccount.id,
        );

        events.emit(AccountBlockedEvent.getName(), event);

        // Wait for the event to be processed
        await nextTick();

        // Assert that the activity was not sent
        expect(sendActivity.mock.lastCall).not.toBeDefined();

        // Assert that the activity was not saved to the database
        expect(context.data.globaldb.set).not.toHaveBeenCalled();
    });

    it('Does not send a reject activity to blocked account on the AccountBlockedEvent if the blocker account cannot be found', async () => {
        // Setup account repository
        const blockedAccount = {
            id: 987,
            username: 'blocked',
            apId: new URL('https://blocked.com/user/987'),
            apInbox: new URL('https://blocked.com/inbox'),
            isInternal: true,
        } as AccountEntity;

        vi.mocked(accountService.getAccountById).mockImplementation((id) => {
            if (id === blockedAccount.id) {
                return Promise.resolve(blockedAccount);
            }

            return Promise.resolve(null);
        });

        // Initialize bridge and emit event
        const bridge = new FediverseBridge(
            events,
            fedifyContextFactory,
            accountService,
            postRepository,
            createRelaySharingService([]),
        );
        await bridge.init();

        const sendActivity = vi.spyOn(context, 'sendActivity');

        const event = new AccountBlockedEvent(blockedAccount.id, 123);

        events.emit(AccountBlockedEvent.getName(), event);

        // Wait for the event to be processed
        await nextTick();

        // Assert that the activity was not sent
        expect(sendActivity.mock.lastCall).not.toBeDefined();

        // Assert that the activity was not saved to the database
        expect(context.data.globaldb.set).not.toHaveBeenCalled();
    });

    it('Does not send a reject activity to blocked account on the AccountBlockedEvent if the blocked account cannot be found', async () => {
        // Setup account repository
        const blockerAccount = {
            id: 123,
            username: 'blocker',
            apId: new URL('https://blocker.com/user/123'),
            apInbox: new URL('https://blocker.com/inbox'),
            isInternal: true,
        } as AccountEntity;

        vi.mocked(accountService.getAccountById).mockImplementation((id) => {
            if (id === blockerAccount.id) {
                return Promise.resolve(blockerAccount);
            }

            return Promise.resolve(null);
        });

        // Initialize bridge and emit event
        const bridge = new FediverseBridge(
            events,
            fedifyContextFactory,
            accountService,
            postRepository,
            createRelaySharingService([]),
        );
        await bridge.init();

        const sendActivity = vi.spyOn(context, 'sendActivity');

        const event = new AccountBlockedEvent(987, blockerAccount.id);

        events.emit(AccountBlockedEvent.getName(), event);

        // Wait for the event to be processed
        await nextTick();

        // Assert that the activity was not sent
        expect(sendActivity.mock.lastCall).not.toBeDefined();

        // Assert that the activity was not saved to the database
        expect(context.data.globaldb.set).not.toHaveBeenCalled();
    });

    it('should create and send a Note activity for internal accounts on the PostCreatedEvent', async () => {
        await bridge.init();

        const sendActivity = vi.spyOn(context, 'sendActivity');
        const globalDbSet = vi.spyOn(context.data.globaldb, 'set');

        const author = Object.create(AccountEntity);
        author.id = 123;
        author.username = 'testuser';
        author.apId = new URL('https://example.com/user/foo');
        author.isInternal = true;
        author.apFollowers = new URL('https://example.com/user/foo/followers');

        const post = Object.create(Post);
        post.id = 456;
        post.author = author;
        post.type = PostType.Note;
        post.content = 'Note content';
        post.apId = new URL('https://example.com/note/post-123');
        post.mentions = [];
        post.uuid = 'cb1e7e92-5560-4ceb-9272-7e9d0e2a7da4';
        post.publishedAt = new Date('2025-01-01T00:00:00Z');

        vi.mocked(postRepository.getById).mockResolvedValue(post);

        const event = new PostCreatedEvent(post.id as number);
        events.emit(PostCreatedEvent.getName(), event);

        await nextTick();

        expect(postRepository.getById).toHaveBeenCalledWith(post.id);
        expect(sendActivity).toHaveBeenCalledOnce();
        expect(context.data.globaldb.set).toHaveBeenCalled();

        const storedActivity = await globalDbSet.mock.calls[0][1];
        await expect(storedActivity).toMatchFileSnapshot(
            './__snapshots__/publish-note-create-activity.json',
        );
    });

    it('should include mentions in the Note activity for internal accounts on the PostCreatedEvent', async () => {
        await bridge.init();
        const globalDbSet = vi.spyOn(context.data.globaldb, 'set');

        const author = Object.create(AccountEntity);
        author.id = 123;
        author.username = 'testuser';
        author.apId = new URL('https://example.com/user/foo');
        author.isInternal = true;
        author.apFollowers = new URL('https://example.com/user/foo/followers');

        const mentionedAccount = Object.create(AccountEntity);
        mentionedAccount.id = 456;
        mentionedAccount.username = 'test';
        mentionedAccount.apId = new URL('https://example.com/@test');
        mentionedAccount.isInternal = true;

        const post = Object.create(Post);
        post.id = 789;
        post.author = author;
        post.type = PostType.Note;
        post.content = 'Hello! @test@example.com';
        post.apId = new URL('https://example.com/note/post-123');
        post.mentions = [mentionedAccount];
        post.uuid = 'cb1e7e92-5560-4ceb-9272-7e9d0e2a7da4';
        post.publishedAt = new Date('2025-01-01T00:00:00Z');

        vi.mocked(postRepository.getById).mockResolvedValue(post);

        const event = new PostCreatedEvent(post.id as number);
        events.emit(PostCreatedEvent.getName(), event);

        await nextTick();

        expect(postRepository.getById).toHaveBeenCalledWith(post.id);

        const storedActivity = await globalDbSet.mock.calls[0][1];
        await expect(storedActivity).toMatchFileSnapshot(
            './__snapshots__/publish-note-create-activity-with-mentions.json',
        );
    });

    it('should create and send an Article activity for internal accounts on the PostCreatedEvent', async () => {
        await bridge.init();

        const sendActivity = vi.spyOn(context, 'sendActivity');
        const globalDbSet = vi.spyOn(context.data.globaldb, 'set');

        const author = Object.create(AccountEntity);
        author.id = 123;
        author.username = 'testuser';
        author.apId = new URL('https://example.com/user/foo');
        author.isInternal = true;
        author.apFollowers = new URL('https://example.com/user/foo/followers');

        const post = Object.create(Post);
        post.id = 456;
        post.author = author;
        post.type = PostType.Article;
        post.title = 'Post title';
        post.content = 'Post content';
        post.excerpt = 'Post excerpt';
        post.imageUrl = new URL('https://example.com/img/456_feature.jpg');
        post.publishedAt = new Date('2025-01-12T10:30:00Z');
        post.url = new URL('https://example.com/post/456');
        post.apId = new URL('https://example.com/article/456');
        post.uuid = 'cb1e7e92-5560-4ceb-9272-7e9d0e2a7da4';

        vi.mocked(postRepository.getById).mockResolvedValue(post);

        const event = new PostCreatedEvent(post.id as number);
        events.emit(PostCreatedEvent.getName(), event);

        await nextTick();

        expect(postRepository.getById).toHaveBeenCalledWith(post.id);
        expect(sendActivity).toHaveBeenCalledOnce();
        expect(context.data.globaldb.set).toHaveBeenCalled();

        const storedActivity = await globalDbSet.mock.calls[0][1];
        await expect(storedActivity).toMatchFileSnapshot(
            './__snapshots__/publish-post-create-activity.json',
        );
    });

    it('should not create or send activities for external accounts on the PostCreatedEvent', async () => {
        await bridge.init();

        const sendActivity = vi.spyOn(context, 'sendActivity');

        const author = Object.create(AccountEntity);
        author.id = 123;
        author.username = 'testuser';
        author.apId = new URL('https://author.com/user/123');
        author.isInternal = false;

        const post = Object.create(Post);
        post.id = 456;
        post.author = author;
        post.type = PostType.Note;
        post.content = 'Test content';

        vi.mocked(postRepository.getById).mockResolvedValue(post);

        const event = new PostCreatedEvent(post.id as number);
        events.emit(PostCreatedEvent.getName(), event);

        await nextTick();

        expect(postRepository.getById).toHaveBeenCalledWith(post.id);
        expect(sendActivity).not.toHaveBeenCalled();
        expect(context.data.globaldb.set).not.toHaveBeenCalled();
    });

    it('should not create or send activities if post is not found on the PostCreatedEvent', async () => {
        await bridge.init();

        const sendActivity = vi.spyOn(context, 'sendActivity');

        vi.mocked(postRepository.getById).mockResolvedValue(null);

        const event = new PostCreatedEvent(123);
        events.emit(PostCreatedEvent.getName(), event);

        await nextTick();

        expect(postRepository.getById).toHaveBeenCalledWith(123);
        expect(sendActivity).not.toHaveBeenCalled();
        expect(context.data.globaldb.set).not.toHaveBeenCalled();
    });

    it('should send update activities on the PostUpdatedEvent for internal accounts', async () => {
        await bridge.init();

        const sendActivity = vi.spyOn(context, 'sendActivity');
        const globalDbSet = vi.spyOn(context.data.globaldb, 'set');

        const author = Object.create(AccountEntity);
        author.id = 123;
        author.username = 'testuser';
        author.apId = new URL('https://example.com/user/foo');
        author.isInternal = true;
        author.apFollowers = new URL('https://example.com/user/foo/followers');

        const post = Object.create(Post);
        post.id = 456;
        post.uuid = 'cb1e7e92-5560-4ceb-9272-7e9d0e2a7da4';
        post.author = author;
        post.type = PostType.Article;
        post.title = 'Updated Post Title';
        post.content = 'Updated post content';
        post.apId = new URL('https://example.com/article/post-456');
        post.publishedAt = new Date('2025-01-01T00:00:00Z');

        vi.mocked(postRepository.getById).mockResolvedValue(post);

        const event = new PostUpdatedEvent(456);
        events.emit(PostUpdatedEvent.getName(), event);

        await nextTick();
        expect(postRepository.getById).toHaveBeenCalledWith(456);
        expect(sendActivity).toHaveBeenCalledOnce();
        expect(context.data.globaldb.set).toHaveBeenCalledTimes(2);

        const storedActivity = await globalDbSet.mock.calls[0][1];
        await expect(storedActivity).toMatchFileSnapshot(
            './__snapshots__/publish-post-update-activity.json',
        );
    });

    it('should not send update activities on the PostUpdatedEvent for external accounts', async () => {
        await bridge.init();

        const sendActivity = vi.spyOn(context, 'sendActivity');

        const author = Object.create(AccountEntity);
        author.id = 123;
        author.username = 'testuser';
        author.apId = new URL('https://external.com/user/foo');
        author.isInternal = false;

        const post = Object.create(Post);
        post.id = 456;
        post.author = author;
        post.type = PostType.Article;
        post.title = 'Updated Post Title';
        post.content = 'Updated post content';
        post.apId = new URL('https://external.com/article/post-456');

        vi.mocked(postRepository.getById).mockResolvedValue(post);

        const event = new PostUpdatedEvent(456);
        events.emit(PostUpdatedEvent.getName(), event);

        await nextTick();
        expect(postRepository.getById).toHaveBeenCalledWith(456);
        expect(sendActivity).not.toHaveBeenCalled();
        expect(context.data.globaldb.set).not.toHaveBeenCalled();
    });

    it('should not send update activities on the PostUpdatedEvent if post is not found', async () => {
        await bridge.init();

        const sendActivity = vi.spyOn(context, 'sendActivity');

        vi.mocked(postRepository.getById).mockResolvedValue(null);

        const event = new PostUpdatedEvent(999);
        events.emit(PostUpdatedEvent.getName(), event);

        await nextTick();
        expect(postRepository.getById).toHaveBeenCalledWith(999);
        expect(sendActivity).not.toHaveBeenCalled();
        expect(context.data.globaldb.set).not.toHaveBeenCalled();
    });

    it('should send update activity on AccountUpdatedEvent for internal accounts', async () => {
        const internalAccount = {
            id: 123,
            username: 'testuser',
            apId: new URL('https://example.com/user/123'),
            apFollowers: new URL('https://example.com/user/123/followers'),
            isInternal: true,
        } as AccountEntity;

        vi.mocked(accountService.getAccountById).mockResolvedValue(
            internalAccount,
        );

        await bridge.init();

        const sendActivity = vi.spyOn(context, 'sendActivity');

        const event = new AccountUpdatedEvent(internalAccount.id);
        events.emit(AccountUpdatedEvent.getName(), event);

        await nextTick();

        expect(accountService.getAccountById).toHaveBeenCalledWith(
            internalAccount.id,
        );
        expect(sendActivity).toHaveBeenCalledOnce();
        expect(context.data.globaldb.set).toHaveBeenCalledOnce();
    });

    it('should not send update activity on AccountUpdatedEvent for external accounts', async () => {
        const externalAccount = {
            id: 456,
            username: 'external',
            apId: new URL('https://external.com/user/456'),
            apFollowers: new URL('https://external.com/user/456/followers'),
            isInternal: false,
        } as AccountEntity;

        vi.mocked(accountService.getAccountById).mockResolvedValue(
            externalAccount,
        );

        await bridge.init();

        const sendActivity = vi.spyOn(context, 'sendActivity');

        const event = new AccountUpdatedEvent(externalAccount.id);
        events.emit(AccountUpdatedEvent.getName(), event);

        await nextTick();

        expect(accountService.getAccountById).toHaveBeenCalledWith(
            externalAccount.id,
        );
        expect(sendActivity).not.toHaveBeenCalled();
        expect(context.data.globaldb.set).not.toHaveBeenCalled();
    });

    it('should not send update activity on AccountUpdatedEvent if account is not found', async () => {
        vi.mocked(accountService.getAccountById).mockResolvedValue(null);

        await bridge.init();

        const sendActivity = vi.spyOn(context, 'sendActivity');

        const event = new AccountUpdatedEvent(999);
        events.emit(AccountUpdatedEvent.getName(), event);

        await nextTick();

        expect(accountService.getAccountById).toHaveBeenCalledWith(999);
        expect(sendActivity).not.toHaveBeenCalled();
        expect(context.data.globaldb.set).not.toHaveBeenCalled();
    });

    describe('relays', () => {
        const relayInbox = new URL('https://relay.example/inbox');
        let relaySharing: InMemoryRelaySharingRepository;

        // Run the bridge's handlers for the event, and wait for them to finish
        const handle = async (name: string, event: unknown) => {
            await Promise.all(
                events.listeners(name).map((listener) => listener(event)),
            );
        };

        const getPost = (
            audience: Audience,
            inReplyTo: number | null,
            deleted = false,
        ) => {
            const author = Object.create(AccountEntity);
            author.id = 123;
            author.username = 'testuser';
            author.apId = new URL('https://example.com/user/foo');
            author.isInternal = true;
            author.apFollowers = new URL(
                'https://example.com/user/foo/followers',
            );

            const post = Object.create(Post);
            post.id = 456;
            post.author = author;
            post.type = PostType.Note;
            post.audience = audience;
            post.inReplyTo = inReplyTo;
            post.content = 'Note content';
            post.apId = new URL('https://example.com/note/post-123');
            post.mentions = [];
            post.uuid = 'cb1e7e92-5560-4ceb-9272-7e9d0e2a7da4';
            post.publishedAt = new Date('2025-01-01T00:00:00Z');
            post.deleted = deleted;

            return post as Post;
        };

        const handlePostDeleted = async (post: Post) => {
            vi.mocked(accountService.getAccountById).mockResolvedValue(
                post.author as AccountEntity,
            );

            await handle(
                PostDeletedEvent.getName(),
                new PostDeletedEvent(
                    post.id as number,
                    post.apId.href,
                    123,
                    post.author.apId.href,
                    'https://example.com/user/foo/followers',
                    'testuser',
                    true,
                ),
            );
        };

        beforeEach(async () => {
            events = new EventEmitter();
            relaySharing = new InMemoryRelaySharingRepository();
            relaySharing.accountIds.add(123);
            bridge = new FediverseBridge(
                events,
                fedifyContextFactory,
                accountService,
                postRepository,
                createRelaySharingService([relayInbox], relaySharing),
            );

            await bridge.init();
        });

        it('should send public posts to the relays', async () => {
            const sendActivity = vi.spyOn(context, 'sendActivity');

            vi.mocked(postRepository.getById).mockResolvedValue(
                getPost(Audience.Public, null),
            );

            await handle(PostCreatedEvent.getName(), new PostCreatedEvent(456));

            expect(sendActivity).toHaveBeenCalledTimes(2);
            expect(sendActivity.mock.calls[1][0]).toEqual({
                username: 'testuser',
            });
            expect(sendActivity.mock.calls[1][1]).toEqual([
                { id: relayInbox, inboxId: relayInbox },
            ]);
            expect(sendActivity.mock.calls[1][2]).toBe(
                sendActivity.mock.calls[0][2],
            );
        });

        it('should not send posts of sites without relay sharing to the relays', async () => {
            const sendActivity = vi.spyOn(context, 'sendActivity');
            const post = getPost(Audience.Public, null);

            relaySharing.accountIds.clear();
            vi.mocked(postRepository.getById).mockResolvedValue(post);

            await handle(PostCreatedEvent.getName(), new PostCreatedEvent(456));
            await handle(PostUpdatedEvent.getName(), new PostUpdatedEvent(456));
            await handlePostDeleted(post);

            expect(sendActivity.mock.calls.map((call) => call[1])).toEqual([
                'followers',
                'followers',
                'followers',
            ]);
        });

        it('should send the deletion but not updates of posts shared before turning relay sharing off', async () => {
            const sendActivity = vi.spyOn(context, 'sendActivity');
            const post = getPost(Audience.Public, null);

            vi.mocked(postRepository.getById).mockResolvedValue(post);

            await handle(PostCreatedEvent.getName(), new PostCreatedEvent(456));
            relaySharing.accountIds.clear();
            await handle(PostUpdatedEvent.getName(), new PostUpdatedEvent(456));
            await handlePostDeleted(post);

            expect(sendActivity.mock.calls.map((call) => call[1])).toEqual([
                'followers',
                [{ id: relayInbox, inboxId: relayInbox }],
                'followers',
                'followers',
                [{ id: relayInbox, inboxId: relayInbox }],
            ]);
            expect(sendActivity.mock.calls[4][2]).toBeInstanceOf(Delete);
        });

        it('should not send updates or the deletion of posts created before turning relay sharing on', async () => {
            const sendActivity = vi.spyOn(context, 'sendActivity');
            const post = getPost(Audience.Public, null);

            vi.mocked(postRepository.getById).mockResolvedValue(post);

            await handle(PostUpdatedEvent.getName(), new PostUpdatedEvent(456));
            await handlePostDeleted(post);

            expect(sendActivity.mock.calls.map((call) => call[1])).toEqual([
                'followers',
                'followers',
            ]);
        });

        it('should not send followers-only posts to the relays', async () => {
            const sendActivity = vi.spyOn(context, 'sendActivity');

            vi.mocked(postRepository.getById).mockResolvedValue(
                getPost(Audience.FollowersOnly, null),
            );

            await handle(PostCreatedEvent.getName(), new PostCreatedEvent(456));
            await handle(PostUpdatedEvent.getName(), new PostUpdatedEvent(456));

            expect(sendActivity.mock.calls.map((call) => call[1])).toEqual([
                'followers',
                'followers',
            ]);
        });

        it('should not send updates to replies to the relays', async () => {
            const sendActivity = vi.spyOn(context, 'sendActivity');

            vi.mocked(postRepository.getById).mockResolvedValue(
                getPost(Audience.Public, 789),
            );

            await handle(PostUpdatedEvent.getName(), new PostUpdatedEvent(456));

            expect(sendActivity.mock.calls.map((call) => call[1])).toEqual([
                'followers',
            ]);
        });

        it('should send the deletion of public posts to the relays', async () => {
            const sendActivity = vi.spyOn(context, 'sendActivity');
            const post = getPost(Audience.Public, null);

            relaySharing.postIds.add(456);
            vi.mocked(postRepository.getById).mockResolvedValue(post);

            await handlePostDeleted(post);

            expect(sendActivity).toHaveBeenCalledTimes(2);
            expect(sendActivity.mock.calls[1][1]).toEqual([
                { id: relayInbox, inboxId: relayInbox },
            ]);
            expect(sendActivity.mock.calls[1][2]).toBeInstanceOf(Delete);
        });

        it('should not send the deletion of followers-only posts to the relays', async () => {
            const sendActivity = vi.spyOn(context, 'sendActivity');
            const post = getPost(Audience.FollowersOnly, null);

            vi.mocked(postRepository.getById).mockResolvedValue(post);

            await handlePostDeleted(post);

            expect(sendActivity.mock.calls.map((call) => call[1])).toEqual([
                'followers',
            ]);
        });

        describe('deleting a post while it is being shared', () => {
            // Lets a test hold a handler at a step until it has run the other
            // handler. Not Promise.withResolvers, as the TS target is es2023.
            const createDeferred = () => {
                let resolve!: () => void;
                const promise = new Promise<void>((r) => {
                    resolve = r;
                });

                return { promise, resolve };
            };

            it('should not send the post to the relays if it is deleted before the share is recorded', async () => {
                const sendActivity = vi.spyOn(context, 'sendActivity');
                const post = getPost(Audience.Public, null);
                const deletedPost = getPost(Audience.Public, null, true);
                const markerReached = createDeferred();
                const markerReleased = createDeferred();

                // Hold the create after its relay check but before it records
                // the post as shared, which is where a deletion finds no marker
                vi.spyOn(relaySharing, 'addSharedPost').mockImplementation(
                    async (postId) => {
                        markerReached.resolve();
                        await markerReleased.promise;
                        relaySharing.postIds.add(postId);
                    },
                );
                vi.mocked(postRepository.getById).mockResolvedValue(post);

                const created = handle(
                    PostCreatedEvent.getName(),
                    new PostCreatedEvent(456),
                );
                await markerReached.promise;

                vi.mocked(postRepository.getById).mockResolvedValue(
                    deletedPost,
                );
                await handlePostDeleted(deletedPost);

                markerReleased.resolve();
                await created;

                expect(
                    sendActivity.mock.calls.filter(
                        (call) => call[1] !== 'followers',
                    ),
                ).toEqual([]);
            });

            it('should send the deletion to the relays if it is handled while the post is being sent to them', async () => {
                const post = getPost(Audience.Public, null);
                const deletedPost = getPost(Audience.Public, null, true);
                const deliveryReached = createDeferred();
                const deliveryReleased = createDeferred();
                let isFirstRelayDelivery = true;

                const sendActivity = vi
                    .spyOn(context, 'sendActivity')
                    .mockImplementation((async (
                        _sender: unknown,
                        recipients: unknown,
                    ) => {
                        if (
                            recipients !== 'followers' &&
                            isFirstRelayDelivery
                        ) {
                            isFirstRelayDelivery = false;
                            deliveryReached.resolve();
                            await deliveryReleased.promise;
                        }
                    }) as never);
                vi.mocked(postRepository.getById).mockResolvedValue(post);

                const created = handle(
                    PostCreatedEvent.getName(),
                    new PostCreatedEvent(456),
                );
                await deliveryReached.promise;

                vi.mocked(postRepository.getById).mockResolvedValue(
                    deletedPost,
                );
                await handlePostDeleted(deletedPost);

                deliveryReleased.resolve();
                await created;

                const activities = sendActivity.mock.calls
                    .filter((call) => call[1] !== 'followers')
                    .map((call) => call[2]);

                expect(activities).toHaveLength(2);
                expect(activities[0]).toBeInstanceOf(Create);
                expect(activities[1]).toBeInstanceOf(Delete);
            });
        });
    });
});
