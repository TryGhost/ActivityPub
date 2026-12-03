import {
    afterEach,
    beforeAll,
    beforeEach,
    describe,
    expect,
    it,
    vi,
} from 'vitest';

import { quoteInteraction } from '@fedify/interaction-controls';
import {
    Article,
    Collection,
    Document,
    Image,
    Link,
    lookupObject,
    Mention,
    Note,
} from '@fedify/vocab';
import type { Logger } from '@logtape/logtape';
import type { Knex } from 'knex';

import type { Account } from '@/account/account.entity';
import { KnexAccountRepository } from '@/account/account.repository.knex';
import { AccountService } from '@/account/account.service';
import type { FedifyContextFactory } from '@/activitypub/fedify-context.factory';
import { AsyncEvents } from '@/core/events';
import {
    error as createError,
    type Error as Err,
    error,
    getError,
    getValue,
    isError,
    ok,
} from '@/core/result';
import { ModerationService } from '@/moderation/moderation.service';
import {
    OutboxType,
    Post,
    PostSummary,
    PostTitle,
    PostType,
} from '@/post/post.entity';
import { KnexPostRepository } from '@/post/post.repository.knex';
import { PostService } from '@/post/post.service';
import { PostQuotedEvent } from '@/post/post-quoted.event';
import { PostUpdatedEvent } from '@/post/post-updated.event';
import type { ImageStorageService } from '@/storage/image-storage.service';
import { createTestDb } from '@/test/db';
import { createFixtureManager, type FixtureManager } from '@/test/fixtures';

vi.mock('@fedify/vocab', async () => {
    const actual = await vi.importActual('@fedify/vocab');
    return {
        ...actual,
        lookupObject: vi.fn().mockResolvedValue(null),
    };
});

vi.mock('@fedify/interaction-controls', () => ({
    quoteInteraction: {
        evaluatePolicy: vi.fn(),
        verifyAuthorization: vi.fn(),
    },
}));

vi.mock('@/lookup-helpers', async () => {
    const original = await vi.importActual('@/lookup-helpers');

    return {
        ...original,
        lookupActorProfile: vi.fn().mockImplementation(async (_ctx, handle) => {
            // Extract username and domain from handle
            const match = handle.match(/@?([^@]+)@(.+)/);
            if (!match) return error('lookup-error');
            const [, username, domain] = match;
            return ok(new URL(`https://${domain}/${username}`));
        }),
    };
});

describe('PostService', () => {
    let db: Knex;
    let postRepository: KnexPostRepository;
    let accountRepository: KnexAccountRepository;
    let fixtureManager: FixtureManager;
    let mockFedifyContextFactory: FedifyContextFactory;
    let imageStorageService: ImageStorageService;
    let moderationService: ModerationService;
    let postService: PostService;
    let accountService: AccountService;
    let account: Account;
    let events: AsyncEvents;
    let logger: Logger;

    beforeAll(async () => {
        db = await createTestDb();
    });

    beforeEach(async () => {
        events = new AsyncEvents();
        logger = {
            info: vi.fn(),
            error: vi.fn(),
            warn: vi.fn(),
            debug: vi.fn(),
        } as unknown as Logger;
        postRepository = new KnexPostRepository(db, events, logger);
        accountRepository = new KnexAccountRepository(db, events);
        fixtureManager = createFixtureManager(db, events);
        mockFedifyContextFactory = {
            getFedifyContext: () => ({
                getDocumentLoader: async () => ({}),
                data: {
                    logger: {
                        info: vi.fn(),
                        error: vi.fn(),
                        warn: vi.fn(),
                    },
                },
            }),
            asyncLocalStorage: {
                getStore: vi.fn(),
                run: vi.fn(),
            },
            registerContext: vi.fn(),
        } as unknown as FedifyContextFactory;

        imageStorageService = {
            verifyFileUrl: vi.fn().mockResolvedValue(ok(true)),
        } as unknown as ImageStorageService;

        moderationService = new ModerationService(db);

        accountService = new AccountService(
            db,
            events,
            accountRepository,
            mockFedifyContextFactory,
        );

        postService = new PostService(
            postRepository,
            accountService,
            mockFedifyContextFactory,
            imageStorageService,
            moderationService,
            logger,
        );

        // Reset the database before each test
        await fixtureManager.reset();

        // Create a test account
        [account] = await fixtureManager.createInternalAccount();
    });

    describe('createNote', () => {
        it('should create a note successfully', async () => {
            const content = 'This is a test note';

            const result = await postService.createNote(account, content);

            if (isError(result)) {
                throw new Error('Result should not be an error');
            }

            const post = getValue(result);
            expect(post).toBeInstanceOf(Post);
            expect(post.author.id).toBe(account.id);
            expect(post.content).toContain(content);
            expect(post.type).toBe(PostType.Note);
            expect(post.inReplyTo).toBeNull();

            // Verify the post was saved to database
            const savedPost = await postRepository.getById(post.id!);
            expect(savedPost).not.toBeNull();
            expect(savedPost!.id).toBe(post.id);
            expect(savedPost!.content).toContain(content);
        });

        it('should handle image URLs correctly', async () => {
            const content = 'This is a test note with an image';
            const imageUrl = new URL('https://example.com/image.jpg');

            const result = await postService.createNote(account, content, [
                { url: imageUrl },
            ]);

            if (isError(result)) {
                throw new Error('Result should not be an error');
            }

            const post = getValue(result);
            expect(post.attachments).toEqual([
                {
                    type: 'Image',
                    mediaType: null,
                    name: null,
                    url: new URL(imageUrl),
                },
            ]);
        });

        it('should handle image URLs and alt text correctly', async () => {
            const content = 'This is a test note with an image';
            const imageUrl = new URL('https://example.com/image.jpg');

            const result = await postService.createNote(account, content, [
                { url: imageUrl, altText: 'Image alt text' },
            ]);

            if (isError(result)) {
                throw new Error('Result should not be an error');
            }

            const post = getValue(result);
            expect(post.attachments).toEqual([
                {
                    type: 'Image',
                    mediaType: null,
                    name: 'Image alt text',
                    url: new URL(imageUrl),
                },
            ]);
        });

        it('should return error when image verification fails', async () => {
            const failingStorageService = {
                verifyFileUrl: vi
                    .fn()
                    .mockResolvedValue(createError('invalid-url')),
            } as unknown as ImageStorageService;

            const serviceWithFailingStorage = new PostService(
                postRepository,
                accountService,
                mockFedifyContextFactory,
                failingStorageService,
                moderationService,
                logger,
            );

            const content = 'This is a test note';

            const result = await serviceWithFailingStorage.createNote(
                account,
                content,
                [{ url: new URL('https://example.com/bad-image.jpg') }],
            );

            expect(isError(result)).toBe(true);
            expect(getError(result as Err<string>)).toBe('invalid-url');
        });

        it('should store mentions in database and format them in content', async () => {
            // Create an external account to mention
            const mentionedAccount =
                await fixtureManager.createExternalAccount();

            const content = `This is a test note mentioning @${mentionedAccount.username}@${mentionedAccount.apId.hostname}`;

            const result = await postService.createNote(account, content);

            if (isError(result)) {
                throw new Error('Result should not be an error');
            }

            const post = getValue(result);
            expect(post).toBeInstanceOf(Post);
            expect(post.author.id).toBe(account.id);
            expect(post.type).toBe(PostType.Note);

            // Verify mention is wrapped in hyperlink in content
            expect(post.content).toBe(
                `<p>This is a test note mentioning <a href="${mentionedAccount.apId}" data-profile="@${mentionedAccount.username}@${mentionedAccount.apId.hostname}" rel="nofollow noopener noreferrer">@${mentionedAccount.username}@${mentionedAccount.apId.hostname}</a></p>`,
            );

            // Verify the post was saved to database
            const savedPost = await postRepository.getById(post.id!);
            expect(savedPost).not.toBeNull();
            expect(savedPost!.id).toBe(post.id);

            // Verify mention is stored in database
            const mentionInDb = await db('mentions')
                .where({
                    post_id: post.id,
                    account_id: mentionedAccount.id,
                })
                .first();
            expect(mentionInDb).not.toBeNull();
            expect(mentionInDb.post_id).toBe(post.id);
            expect(mentionInDb.account_id).toBe(mentionedAccount.id);
        });
    });

    describe('createReply', () => {
        it('should create a reply to a post successfully', async () => {
            // First create an original post to reply to
            const originalPost = await fixtureManager.createPost(account);
            const replyContent = 'This is a test reply';

            const result = await postService.createReply(
                account,
                replyContent,
                originalPost.apId,
            );

            if (isError(result)) {
                throw new Error('Result should not be an error');
            }

            const reply = getValue(result);
            expect(reply).toBeInstanceOf(Post);
            expect(reply.author.id).toBe(account.id);
            expect(reply.content).toContain(replyContent);
            expect(reply.type).toBe(PostType.Note);
            expect(reply.inReplyTo).toBe(originalPost.id);

            // Verify the reply was saved to database
            const savedReply = await postRepository.getById(reply.id!);
            expect(savedReply).not.toBeNull();
            expect(savedReply!.id).toBe(reply.id);
            expect(savedReply!.content).toContain(replyContent);
            expect(savedReply!.inReplyTo).toBe(originalPost.id);
        });

        it('should handle replying to external posts', async () => {
            // Create an external account
            const externalAccount =
                await fixtureManager.createExternalAccount();

            // Create a post for that external account
            const externalPost =
                await fixtureManager.createPost(externalAccount);

            const replyContent = 'This is a reply to an external post';

            const result = await postService.createReply(
                account,
                replyContent,
                externalPost.apId,
            );

            if (isError(result)) {
                throw new Error('Result should not be an error');
            }

            const reply = getValue(result);
            expect(reply.inReplyTo).toBe(externalPost.id);
        });

        it('should return error when replying to nonexistent post', async () => {
            const nonExistentPostUrl = new URL(
                'https://example.com/posts/nonexistent',
            );
            const replyContent = 'This reply will fail';

            const result = await postService.createReply(
                account,
                replyContent,
                nonExistentPostUrl,
            );

            if (!isError(result)) {
                throw new Error('Expected result to be an error');
            }
            expect(getError(result)).toBe('upstream-error');
        });

        it('should not allow replying to a post when blocked by the post author', async () => {
            // Create another account (post author)
            const [postAuthor] = await fixtureManager.createInternalAccount();

            // Create a post from the post author
            const originalPost = await fixtureManager.createPost(postAuthor);

            // Block the replier
            await fixtureManager.createBlock(postAuthor, account);

            const replyContent = 'This reply should not be allowed';

            const result = await postService.createReply(
                account,
                replyContent,
                originalPost.apId,
            );

            if (!isError(result)) {
                throw new Error('Expected result to be an error');
            }

            expect(getError(result)).toBe('cannot-interact');
        });

        it('should store mentions in database and format them in content', async () => {
            // Create an original post to reply to
            const originalPost = await fixtureManager.createPost(account);

            // Create an external account to mention
            const mentionedAccount =
                await fixtureManager.createExternalAccount();

            const replyContent = `This is a reply mentioning @${mentionedAccount.username}@${mentionedAccount.apId.hostname}`;

            const result = await postService.createReply(
                account,
                replyContent,
                originalPost.apId,
            );

            if (isError(result)) {
                throw new Error('Result should not be an error');
            }

            const reply = getValue(result);
            expect(reply).toBeInstanceOf(Post);
            expect(reply.author.id).toBe(account.id);
            expect(reply.type).toBe(PostType.Note);
            expect(reply.inReplyTo).toBe(originalPost.id);

            // Verify mention is wrapped in hyperlink in content
            expect(reply.content).toBe(
                `<p>This is a reply mentioning <a href="${mentionedAccount.apId}" data-profile="@${mentionedAccount.username}@${mentionedAccount.apId.hostname}" rel="nofollow noopener noreferrer">@${mentionedAccount.username}@${mentionedAccount.apId.hostname}</a></p>`,
            );

            // Verify the reply was saved to database
            const savedReply = await postRepository.getById(reply.id!);
            expect(savedReply).not.toBeNull();
            expect(savedReply!.id).toBe(reply.id);
            expect(savedReply!.inReplyTo).toBe(originalPost.id);

            // Verify mention is stored in database
            const mentionInDb = await db('mentions')
                .where({
                    post_id: reply.id,
                    account_id: mentionedAccount.id,
                })
                .first();
            expect(mentionInDb).not.toBeNull();
            expect(mentionInDb.post_id).toBe(reply.id);
            expect(mentionInDb.account_id).toBe(mentionedAccount.id);
        });
    });

    describe('quotes we write', () => {
        let quotedAuthor: Account;
        let quoted: Post;

        const authorizationId = new URL(
            'https://example.com/quote-authorizations/1',
        );

        beforeEach(async () => {
            vi.mocked(quoteInteraction.evaluatePolicy).mockReset();
            vi.mocked(quoteInteraction.verifyAuthorization).mockReset();

            quotedAuthor = await fixtureManager.createExternalAccount();
            quoted = await fixtureManager.createPost(quotedAuthor);

            vi.mocked(lookupObject).mockResolvedValue(
                new Note({
                    id: quoted.apId,
                    attribution: quotedAuthor.apId,
                    content: quoted.content,
                }),
            );
            vi.mocked(quoteInteraction.evaluatePolicy).mockResolvedValue({
                result: 'automatic',
                reason: { type: 'public' },
            });
        });

        afterEach(() => {
            vi.mocked(lookupObject).mockResolvedValue(null);
        });

        async function createPendingQuote() {
            const result = await postService.createQuote(
                account,
                'My take',
                quoted.apId,
            );
            if (isError(result)) {
                throw new Error(`Unexpected error: ${getError(result)}`);
            }
            return getValue(result);
        }

        function mockAuthorizationVerified() {
            vi.mocked(quoteInteraction.verifyAuthorization).mockResolvedValue({
                verified: true,
                authorizationId,
            } as Awaited<
                ReturnType<typeof quoteInteraction.verifyAuthorization>
            >);
        }

        describe('createQuote', () => {
            it('stores a pending quote with the fallback link', async () => {
                const post = await createPendingQuote();

                const saved = await postRepository.getById(post.id);
                expect(saved?.quote).toEqual({
                    id: quoted.id,
                    apId: quoted.apId,
                    authorization: null,
                });
                expect(saved?.content).toBe(
                    `<p class="quote-inline">RE: <a href="${quoted.url.href}">${quoted.url.href}</a></p><p>My take</p>`,
                );
                expect(
                    vi.mocked(quoteInteraction.evaluatePolicy).mock.calls[0][1],
                ).toMatchObject({ requester: account.apId });
            });

            it('refuses to quote a post whose policy does not allow it', async () => {
                vi.mocked(quoteInteraction.evaluatePolicy).mockResolvedValue({
                    result: 'denied',
                    reason: { type: 'missingPolicy' },
                });

                const result = await postService.createQuote(
                    account,
                    'My take',
                    quoted.apId,
                );

                expect(isError(result) && getError(result)).toBe(
                    'quote-not-allowed',
                );
                expect(
                    await db('posts').where('author_id', account.id).first(),
                ).toBeUndefined();
            });

            it('refuses to quote an author who blocked us', async () => {
                await fixtureManager.createBlock(quotedAuthor, account);

                const result = await postService.createQuote(
                    account,
                    'My take',
                    quoted.apId,
                );

                expect(isError(result) && getError(result)).toBe(
                    'cannot-interact',
                );
                expect(quoteInteraction.evaluatePolicy).not.toHaveBeenCalled();
            });
        });

        describe('approvePendingQuote', () => {
            it('stores the authorization and announces the update', async () => {
                const post = await createPendingQuote();
                mockAuthorizationVerified();
                const updated = vi.fn();
                events.on(PostUpdatedEvent.getName(), updated);

                const result = await postService.approvePendingQuote(
                    {
                        quotingApId: post.apId,
                        quotedApId: quoted.apId,
                        actorApId: quotedAuthor.apId,
                    },
                    authorizationId,
                );

                expect(isError(result)).toBe(false);
                const saved = await postRepository.getById(post.id);
                expect(saved?.quote?.authorization).toEqual(authorizationId);
                expect(updated).toHaveBeenCalledWith(
                    new PostUpdatedEvent(post.id as number),
                );
                expect(
                    vi.mocked(quoteInteraction.verifyAuthorization).mock
                        .calls[0][1],
                ).toMatchObject({
                    authorization: authorizationId,
                    interactingObject: post.apId,
                    interactionTarget: quoted.apId,
                    attributedTo: quotedAuthor.apId,
                });
            });

            it('ignores an Accept from someone other than the quoted author', async () => {
                const post = await createPendingQuote();
                const otherAccount =
                    await fixtureManager.createExternalAccount();

                const result = await postService.approvePendingQuote(
                    {
                        quotingApId: post.apId,
                        quotedApId: quoted.apId,
                        actorApId: otherAccount.apId,
                    },
                    authorizationId,
                );

                expect(isError(result) && getError(result).type).toBe(
                    'not-quoted-author',
                );
                const saved = await postRepository.getById(post.id);
                expect(saved?.isQuotePending).toBe(true);
            });

            it('keeps the quote pending when the authorization fails verification', async () => {
                const post = await createPendingQuote();
                vi.mocked(
                    quoteInteraction.verifyAuthorization,
                ).mockResolvedValue({
                    verified: false,
                    failure: { type: 'originMismatch' },
                } as unknown as Awaited<
                    ReturnType<typeof quoteInteraction.verifyAuthorization>
                >);

                const result = await postService.approvePendingQuote(
                    {
                        quotingApId: post.apId,
                        quotedApId: quoted.apId,
                        actorApId: quotedAuthor.apId,
                    },
                    authorizationId,
                );

                expect(isError(result) && getError(result)).toEqual({
                    type: 'authorization-unverified',
                    failure: 'originMismatch',
                });
                const saved = await postRepository.getById(post.id);
                expect(saved?.isQuotePending).toBe(true);
            });
        });

        describe('rejectPendingQuote', () => {
            it('drops the quote and keeps the fallback link', async () => {
                const post = await createPendingQuote();
                const updated = vi.fn();
                events.on(PostUpdatedEvent.getName(), updated);

                const result = await postService.rejectPendingQuote({
                    quotingApId: post.apId,
                    quotedApId: quoted.apId,
                    actorApId: quotedAuthor.apId,
                });

                expect(isError(result)).toBe(false);
                const saved = await postRepository.getById(post.id);
                expect(saved?.quote).toBeNull();
                expect(saved?.content).toContain('class="quote-inline"');
                expect(updated).toHaveBeenCalledWith(
                    new PostUpdatedEvent(post.id as number),
                );
            });

            it('does not drop a quote that was already approved', async () => {
                const post = await createPendingQuote();
                mockAuthorizationVerified();
                const response = {
                    quotingApId: post.apId,
                    quotedApId: quoted.apId,
                    actorApId: quotedAuthor.apId,
                };
                await postService.approvePendingQuote(
                    response,
                    authorizationId,
                );

                const result = await postService.rejectPendingQuote(response);

                expect(isError(result) && getError(result).type).toBe(
                    'quote-not-pending',
                );
                const saved = await postRepository.getById(post.id);
                expect(saved?.quote?.authorization).toEqual(authorizationId);
            });
        });
    });

    describe('likePost', () => {
        it('should like a post successfully', async () => {
            const [likeAccount] = await fixtureManager.createInternalAccount();

            const post = await fixtureManager.createPost(account);

            const result = await postService.likePost(likeAccount, post);

            expect(isError(result)).toBe(false);

            const postWasLiked = await postRepository.isLikedByAccount(
                post.id!,
                likeAccount.id,
            );

            expect(postWasLiked).toBe(true);
        });

        it('should return error when moderation check fails', async () => {
            const [accountToBlock] =
                await fixtureManager.createInternalAccount();

            const post = await fixtureManager.createPost(account);

            await fixtureManager.createBlock(account, accountToBlock);

            const result = await postService.likePost(accountToBlock, post);

            expect(isError(result)).toBe(true);
            expect(getError(result as Err<string>)).toBe('cannot-interact');

            const postWasLiked = await postRepository.isLikedByAccount(
                post.id!,
                accountToBlock.id,
            );

            expect(postWasLiked).toBe(false);
        });
    });

    describe('repostByApId', () => {
        it('should repost a post successfully', async () => {
            // Create a post to repost
            const postToRepost = await fixtureManager.createPost(account);

            // Create another account to repost the post
            const [reposter] = await fixtureManager.createInternalAccount();

            const result = await postService.repostByApId(
                reposter,
                postToRepost.apId,
            );

            if (isError(result)) {
                throw new Error('Result should not be an error');
            }

            const repostedPost = getValue(result);
            expect(repostedPost.id).toBe(postToRepost.id);

            // Verify the post was reposted
            const wasReposted = await postService.isRepostedByAccount(
                repostedPost.id!,
                reposter.id,
            );
            expect(wasReposted).toBe(true);
        });

        it('should handle reposting an external post', async () => {
            // Create an external account
            const externalAccount =
                await fixtureManager.createExternalAccount();

            // Create a post from the external account
            const externalPost =
                await fixtureManager.createPost(externalAccount);

            const result = await postService.repostByApId(
                account,
                externalPost.apId,
            );

            if (isError(result)) {
                throw new Error('Result should not be an error');
            }

            const repostedPost = getValue(result);
            expect(repostedPost.id).toBe(externalPost.id);

            // Verify the post was reposted
            const wasReposted = await postService.isRepostedByAccount(
                repostedPost.id!,
                account.id,
            );
            expect(wasReposted).toBe(true);
        });

        it('should return error when trying to repost a nonexistent post', async () => {
            const nonExistentPostUrl = new URL(
                'https://example.com/posts/nonexistent',
            );

            const result = await postService.repostByApId(
                account,
                nonExistentPostUrl,
            );

            if (!isError(result)) {
                throw new Error('Expected result to be an error');
            }
            expect(getError(result)).toBe('upstream-error');
        });

        it('should return error when trying to repost an already reposted post', async () => {
            // Create a post to repost
            const postToRepost = await fixtureManager.createPost(account);

            // Create another account to repost the post
            const [reposter] = await fixtureManager.createInternalAccount();

            // Repost the post once and make sure it succeeds
            const firstRepost = await postService.repostByApId(
                reposter,
                postToRepost.apId,
            );
            expect(isError(firstRepost)).toBe(false);

            // Try to repost it again
            const result = await postService.repostByApId(
                reposter,
                postToRepost.apId,
            );

            if (!isError(result)) {
                throw new Error('Expected result to be an error');
            }
            expect(getError(result)).toBe('already-reposted');
        });

        it('should not allow reposting a post when blocked by the post author', async () => {
            // Create another account (post author)
            const [postAuthor] = await fixtureManager.createInternalAccount();

            // Create a post from the post author
            const originalPost = await fixtureManager.createPost(postAuthor);

            // Block the reposter
            await fixtureManager.createBlock(postAuthor, account);

            const result = await postService.repostByApId(
                account,
                originalPost.apId,
            );

            if (!isError(result)) {
                throw new Error('Expected result to be an error');
            }

            expect(getError(result)).toBe('cannot-interact');

            // Verify the post was not reposted
            const wasReposted = await postService.isRepostedByAccount(
                originalPost.id!,
                account.id,
            );
            expect(wasReposted).toBe(false);
        });
    });

    describe('updateInteractionCounts', () => {
        it('returns an error if called for an internal account', async () => {
            const [author, _site, _number] =
                await fixtureManager.createInternalAccount();
            const post = await fixtureManager.createPost(author);

            const result = await postService.updateInteractionCounts(post);

            expect(isError(result)).toBe(true);
            expect(getError(result as Err<string>)).toBe('post-is-internal');
        });

        it('returns an error if the remote object is not found', async () => {
            const author = await fixtureManager.createExternalAccount();
            const post = await fixtureManager.createPost(author);

            const result = await postService.updateInteractionCounts(post);

            expect(isError(result)).toBe(true);
            expect(getError(result as Err<string>)).toBe('upstream-error');
        });

        it('does not update interaction counts if the counts have not changed', async () => {
            const author = await fixtureManager.createExternalAccount();
            const post = await fixtureManager.createPost(author);

            // Add 2 likes and 1 repost
            const [likeAccount1] = await fixtureManager.createInternalAccount();
            const [likeAccount2] = await fixtureManager.createInternalAccount();
            const [repostAccount] =
                await fixtureManager.createInternalAccount();

            await postService.likePost(likeAccount1, post);
            await postService.likePost(likeAccount2, post);
            await postService.repostByApId(repostAccount, post.apId);

            const updatedPost = await postRepository.getById(post.id!);

            // Set up spies on the post methods
            const setLikeCountSpy = vi.spyOn(post, 'setLikeCount');
            const setRepostCountSpy = vi.spyOn(post, 'setRepostCount');

            // Now try to update the interactions with the same counts
            vi.mocked(lookupObject).mockResolvedValue(
                new Note({
                    id: post.apId,
                    likes: new Collection({
                        totalItems: 2,
                    }),
                    shares: new Collection({
                        totalItems: 1,
                    }),
                }),
            );
            const result = await postService.updateInteractionCounts(
                updatedPost!,
            );

            expect(isError(result)).toBe(false);
            expect(setLikeCountSpy).not.toHaveBeenCalled();
            expect(setRepostCountSpy).not.toHaveBeenCalled();

            // Check that the post's like and repost counts have not changed
            const savedPost = await postRepository.getById(post.id!);
            expect(savedPost).not.toBeNull();
            expect(savedPost!.likeCount).toBe(2);
            expect(savedPost!.repostCount).toBe(1);
        });

        it('updates interaction counts if the counts have changed', async () => {
            const author = await fixtureManager.createExternalAccount();
            const post = await fixtureManager.createPost(author);

            // Add 2 likes and 1 repost
            const [likeAccount1] = await fixtureManager.createInternalAccount();
            const [likeAccount2] = await fixtureManager.createInternalAccount();
            const [repostAccount] =
                await fixtureManager.createInternalAccount();

            await postService.likePost(likeAccount1, post);
            await postService.likePost(likeAccount2, post);
            await postService.repostByApId(repostAccount, post.apId);

            const updatedPost = await postRepository.getById(post.id!);

            // Now update interactions counts (there is one more like and one less repost)
            vi.mocked(lookupObject).mockResolvedValue(
                new Note({
                    id: post.apId,
                    likes: new Collection({
                        totalItems: 3,
                    }),
                    shares: new Collection({
                        totalItems: 0,
                    }),
                }),
            );
            const result = await postService.updateInteractionCounts(
                updatedPost!,
            );

            expect(isError(result)).toBe(false);

            // Check that the post's like and repost counts have changed
            const savedPost = await postRepository.getById(post.id!);
            expect(savedPost).not.toBeNull();
            expect(savedPost!.likeCount).toBe(3);
            expect(savedPost!.repostCount).toBe(0);
        });
    });

    describe('getByApId', () => {
        it('should handle attachments correctly for incoming posts with Image type attachment', async () => {
            const author = await fixtureManager.createExternalAccount();
            const attachmentUrl = new URL('https://example.com/image.jpg');

            vi.mocked(lookupObject).mockResolvedValue(
                new Note({
                    id: new URL('https://example.com/post/1'),
                    content: 'Test post with attachment',
                    attachments: [
                        new Image({
                            url: attachmentUrl,
                        }),
                    ],
                    attribution: author.apId,
                    published: Temporal.Now.instant(),
                }),
            );

            const result = await postService.getByApId(
                new URL('https://example.com/post/1'),
            );

            if (isError(result)) {
                throw new Error('Result should not be an error');
            }

            const post = getValue(result);
            expect(post.attachments).toHaveLength(1);
            expect(post.attachments[0]).toMatchObject({
                type: 'Image',
                url: attachmentUrl,
            });
        });

        it('should persist sensitive flag for incoming sensitive posts', async () => {
            const author = await fixtureManager.createExternalAccount();
            const apId = new URL('https://example.com/post/sensitive');

            vi.mocked(lookupObject).mockResolvedValue(
                new Note({
                    id: apId,
                    content: 'Test sensitive post',
                    sensitive: true,
                    attribution: author.apId,
                    published: Temporal.Now.instant(),
                }),
            );

            const result = await postService.getByApId(apId);

            if (isError(result)) {
                throw new Error('Result should not be an error');
            }

            const post = getValue(result);
            expect(post.sensitive).toBe(true);

            const savedPost = await postRepository.getByApId(apId);
            expect(savedPost?.sensitive).toBe(true);
        });

        it('treats the summary as a content warning for sensitive posts', async () => {
            const author = await fixtureManager.createExternalAccount();
            const apId = new URL('https://example.com/post/sensitive-cw');

            vi.mocked(lookupObject).mockResolvedValue(
                new Note({
                    id: apId,
                    content: 'Test sensitive post',
                    sensitive: true,
                    summary: 'Eye contact',
                    attribution: author.apId,
                    published: Temporal.Now.instant(),
                }),
            );

            const result = await postService.getByApId(apId);

            if (isError(result)) {
                throw new Error('Result should not be an error');
            }

            const post = getValue(result);
            expect(post.contentWarning).toBe('Eye contact');
            expect(post.summary).toBeNull();

            const savedPost = await postRepository.getByApId(apId);
            expect(savedPost?.contentWarning).toBe('Eye contact');
            expect(savedPost?.summary).toBeNull();
        });

        it('should persist sensitive flag for incoming sensitive articles', async () => {
            const author = await fixtureManager.createExternalAccount();
            const apId = new URL('https://example.com/articles/sensitive');

            vi.mocked(lookupObject).mockResolvedValue(
                new Article({
                    id: apId,
                    content: 'Test sensitive article',
                    sensitive: true,
                    attribution: author.apId,
                    published: Temporal.Now.instant(),
                }),
            );

            const result = await postService.getByApId(apId);

            if (isError(result)) {
                throw new Error('Result should not be an error');
            }

            const post = getValue(result);
            expect(post.type).toBe(PostType.Article);
            expect(post.sensitive).toBe(true);
        });

        it('should default incoming posts to not sensitive', async () => {
            const author = await fixtureManager.createExternalAccount();
            const apId = new URL('https://example.com/post/not-sensitive');

            vi.mocked(lookupObject).mockResolvedValue(
                new Note({
                    id: apId,
                    content: 'Test non-sensitive post',
                    attribution: author.apId,
                    published: Temporal.Now.instant(),
                }),
            );

            const result = await postService.getByApId(apId);

            if (isError(result)) {
                throw new Error('Result should not be an error');
            }

            const post = getValue(result);
            expect(post.sensitive).toBe(false);
        });

        it('should handle attachments correctly for incoming posts with Document type attachment', async () => {
            const author = await fixtureManager.createExternalAccount();
            const attachmentUrl = new URL('https://example.com/image.jpg');

            vi.mocked(lookupObject).mockResolvedValue(
                new Note({
                    id: new URL('https://example.com/post/1'),
                    content: 'Test post with attachment',
                    attachments: [
                        new Document({
                            url: attachmentUrl,
                            mediaType: 'image/jpeg',
                        }),
                    ],
                    attribution: author.apId,
                    published: Temporal.Now.instant(),
                }),
            );

            const result = await postService.getByApId(
                new URL('https://example.com/post/1'),
            );

            if (isError(result)) {
                throw new Error('Result should not be an error');
            }

            const post = getValue(result);
            expect(post.attachments).toHaveLength(1);
            expect(post.attachments[0]).toMatchObject({
                type: 'Document',
                mediaType: 'image/jpeg',
                url: attachmentUrl,
            });
        });

        it('should handle attachments correctly for incoming posts with multiple urls', async () => {
            const author = await fixtureManager.createExternalAccount();

            vi.mocked(lookupObject).mockResolvedValue(
                new Note({
                    id: new URL('https://example.com/post/1'),
                    content: 'Test post with attachment',
                    attachments: [
                        new Document({
                            urls: [
                                new Link({
                                    href: new URL(
                                        'https://example.com/image.jpg',
                                    ),
                                    mediaType: 'image/jpeg',
                                }),
                                new Link({
                                    href: new URL(
                                        'https://example.com/image.avif',
                                    ),
                                    mediaType: 'image/avif',
                                }),
                            ],
                        }),
                    ],
                    attribution: author.apId,
                    published: Temporal.Now.instant(),
                }),
            );

            const result = await postService.getByApId(
                new URL('https://example.com/post/1'),
            );

            if (isError(result)) {
                throw new Error('Result should not be an error');
            }

            const post = getValue(result);
            expect(post.attachments).toHaveLength(1);
            expect(post.attachments[0]).toMatchObject({
                type: 'Document',
                mediaType: 'image/jpeg',
                url: new URL('https://example.com/image.jpg'),
            });
        });

        it('should handle duplicate mentions', async () => {
            const authorAccount = await fixtureManager.createExternalAccount();
            const mentionedAccount =
                await fixtureManager.createExternalAccount();

            const apId = new URL('https://blahblah.com/post/1');

            vi.mocked(lookupObject).mockResolvedValue(
                new Note({
                    id: apId,
                    content: `<a class="u-url list-slug" href="${mentionedAccount.apId}" rel="external nofollow noopener" target="_blank">@${mentionedAccount.username}@${mentionedAccount.apId.hostname}</a> Very nice shot! And luckily the water was so calm.`,
                    published: Temporal.Instant.from(
                        '2025-07-14T22:29:48+00:00',
                    ),
                    attribution: authorAccount.apId,
                    tags: [
                        new Mention({
                            href: mentionedAccount.apId,
                            name: `@${mentionedAccount.username}@${mentionedAccount.apId.hostname}`,
                        }),
                        new Mention({
                            href: mentionedAccount.apId,
                            name: `@${mentionedAccount.username}@${mentionedAccount.apId.hostname}`,
                        }),
                    ],
                }),
            );

            const result = await postService.getByApId(apId);

            if (isError(result)) {
                throw new Error(
                    `Result should not be an error: ${getError(result)}`,
                );
            }

            const post = getValue(result);
            expect(post).not.toBeNull();
            expect(post.mentions).toHaveLength(1);
            expect(post.mentions[0].username).toBe(mentionedAccount.username);
            expect(post.mentions[0].apId).toEqual(mentionedAccount.apId);
        });

        it('should still return successful mentions when some lookups fail', async () => {
            const authorAccount = await fixtureManager.createExternalAccount();
            const mentionedAccount =
                await fixtureManager.createExternalAccount();

            const unknownAccountUrl = new URL(
                'https://unknown.example.com/users/ghost',
            );
            const apId = new URL('https://blahblah.com/post/2');

            vi.mocked(lookupObject).mockResolvedValue(
                new Note({
                    id: apId,
                    content: 'Hello mentions',
                    published: Temporal.Instant.from(
                        '2025-07-14T22:29:48+00:00',
                    ),
                    attribution: authorAccount.apId,
                    tags: [
                        new Mention({
                            href: mentionedAccount.apId,
                            name: `@${mentionedAccount.username}@${mentionedAccount.apId.hostname}`,
                        }),
                        new Mention({
                            href: unknownAccountUrl,
                            name: '@ghost@unknown.example.com',
                        }),
                    ],
                }),
            );

            const result = await postService.getByApId(apId);

            if (isError(result)) {
                throw new Error(
                    `Result should not be an error: ${getError(result)}`,
                );
            }

            const post = getValue(result);
            expect(post).not.toBeNull();
            expect(post.mentions).toHaveLength(1);
            expect(post.mentions[0].username).toBe(mentionedAccount.username);
            expect(post.mentions[0].apId).toEqual(mentionedAccount.apId);
        });

        describe('quotes', () => {
            let quotedListener: ReturnType<
                typeof vi.fn<(event: PostQuotedEvent) => void>
            >;

            beforeEach(() => {
                vi.mocked(quoteInteraction.verifyAuthorization).mockReset();
                quotedListener = vi.fn();
                events.on(PostQuotedEvent.getName(), quotedListener);
            });

            const quoteApId = new URL('https://example.com/post/quote');
            const quotedApId = new URL('https://example.com/post/quoted');
            const authorizationId = new URL(
                'https://example.com/authorizations/1',
            );

            async function mockQuoteObjects({
                withAuthorization,
            }: {
                withAuthorization: boolean;
            }) {
                const quotingAuthor =
                    await fixtureManager.createExternalAccount();
                const quotedAuthor =
                    await fixtureManager.createExternalAccount();

                const quoted = new Note({
                    id: quotedApId,
                    content: 'Quoted post',
                    attribution: quotedAuthor.apId,
                    published: Temporal.Now.instant(),
                });
                const quoting = new Note({
                    id: quoteApId,
                    content: 'Quoting post',
                    attribution: quotingAuthor.apId,
                    published: Temporal.Now.instant(),
                    quote: quotedApId,
                    quoteAuthorization: withAuthorization
                        ? authorizationId
                        : null,
                });

                vi.mocked(lookupObject).mockImplementation(async (id) => {
                    const href = id.toString();
                    if (href === quoteApId.href) return quoting;
                    if (href === quotedApId.href) return quoted;
                    return null;
                });

                return { quotedAuthor, quoting };
            }

            it('stores the quoted post when the quote authorization verifies', async () => {
                const { quotedAuthor } = await mockQuoteObjects({
                    withAuthorization: true,
                });
                vi.mocked(
                    quoteInteraction.verifyAuthorization,
                ).mockResolvedValue({
                    verified: true,
                    authorizationId,
                } as Awaited<
                    ReturnType<typeof quoteInteraction.verifyAuthorization>
                >);

                const result = await postService.getByApId(quoteApId);
                if (isError(result)) {
                    throw new Error(`Unexpected error: ${getError(result)}`);
                }

                const quotedPost = await postRepository.getByApId(quotedApId);
                expect(quotedPost).not.toBeNull();
                expect(getValue(result).quote?.id).toBe(quotedPost?.id);

                const savedPost = await postRepository.getByApId(quoteApId);
                expect(savedPost?.quote).toEqual({
                    id: quotedPost?.id,
                    apId: quotedApId,
                    authorization: authorizationId,
                });
                expect(quotedListener).toHaveBeenCalledOnce();
                expect(quotedListener.mock.calls[0][0].getPostId()).toBe(
                    savedPost?.id,
                );

                expect(
                    vi.mocked(quoteInteraction.verifyAuthorization).mock
                        .calls[0][1],
                ).toMatchObject({
                    authorization: authorizationId,
                    interactionTarget: quotedApId,
                    attributedTo: quotedAuthor.apId,
                });
            });

            it('stores a plain post when the quote has no authorization', async () => {
                await mockQuoteObjects({ withAuthorization: false });

                const result = await postService.getByApId(quoteApId);
                if (isError(result)) {
                    throw new Error(`Unexpected error: ${getError(result)}`);
                }

                expect(getValue(result).quote).toBeNull();
                expect(await postRepository.getByApId(quotedApId)).toBeNull();
                expect(
                    quoteInteraction.verifyAuthorization,
                ).not.toHaveBeenCalled();
                expect(quotedListener).not.toHaveBeenCalled();
            });

            it('stores a plain post when the quote authorization fails verification', async () => {
                await mockQuoteObjects({ withAuthorization: true });
                vi.mocked(
                    quoteInteraction.verifyAuthorization,
                ).mockResolvedValue({
                    verified: false,
                    failure: { type: 'originMismatch' },
                } as unknown as Awaited<
                    ReturnType<typeof quoteInteraction.verifyAuthorization>
                >);

                const result = await postService.getByApId(quoteApId);
                if (isError(result)) {
                    throw new Error(`Unexpected error: ${getError(result)}`);
                }

                expect(getValue(result).quote).toBeNull();
                const savedPost = await postRepository.getByApId(quoteApId);
                expect(savedPost?.quote).toBeNull();
            });

            describe('attachApprovedQuote', () => {
                async function storePendingQuote() {
                    const { quoting } = await mockQuoteObjects({
                        withAuthorization: false,
                    });
                    const result = await postService.getByApId(quoteApId);
                    if (isError(result)) {
                        throw new Error(
                            `Unexpected error: ${getError(result)}`,
                        );
                    }
                    expect(getValue(result).quote).toBeNull();

                    return quoting.clone({
                        quoteAuthorization: authorizationId,
                    });
                }

                it('attaches the quote once the approval arrives', async () => {
                    const approved = await storePendingQuote();
                    vi.mocked(
                        quoteInteraction.verifyAuthorization,
                    ).mockResolvedValue({
                        verified: true,
                        authorizationId,
                    } as Awaited<
                        ReturnType<typeof quoteInteraction.verifyAuthorization>
                    >);

                    await postService.attachApprovedQuote(approved);

                    const quotedPost =
                        await postRepository.getByApId(quotedApId);
                    const savedPost = await postRepository.getByApId(quoteApId);
                    expect(quotedPost).not.toBeNull();
                    expect(savedPost?.quote).toEqual({
                        id: quotedPost?.id,
                        apId: quotedApId,
                        authorization: authorizationId,
                    });
                    expect(quotedListener).toHaveBeenCalledOnce();
                    expect(quotedListener.mock.calls[0][0].getPostId()).toBe(
                        savedPost?.id,
                    );
                });

                it('leaves the post unquoted when the approval fails verification', async () => {
                    const approved = await storePendingQuote();
                    vi.mocked(
                        quoteInteraction.verifyAuthorization,
                    ).mockResolvedValue({
                        verified: false,
                        failure: { type: 'originMismatch' },
                    } as unknown as Awaited<
                        ReturnType<typeof quoteInteraction.verifyAuthorization>
                    >);

                    await postService.attachApprovedQuote(approved);

                    const savedPost = await postRepository.getByApId(quoteApId);
                    expect(savedPost?.quote).toBeNull();
                    expect(quotedListener).not.toHaveBeenCalled();
                });

                it('ignores an update attributed to someone other than the post author', async () => {
                    const approved = await storePendingQuote();
                    const otherAccount =
                        await fixtureManager.createExternalAccount();

                    await postService.attachApprovedQuote(
                        approved.clone({ attribution: otherAccount.apId }),
                    );

                    const savedPost = await postRepository.getByApId(quoteApId);
                    expect(savedPost?.quote).toBeNull();
                    expect(
                        quoteInteraction.verifyAuthorization,
                    ).not.toHaveBeenCalled();
                });
            });
        });
    });

    describe('getOutboxForAccount', () => {
        it('should return posts and reposts for an account with pagination', async () => {
            //Original Post 1
            const post1 = await fixtureManager.createPost(account);

            //Post Reposted by account
            const [authorAccount2] =
                await fixtureManager.createInternalAccount();
            const post2 = await fixtureManager.createPost(authorAccount2);
            post2.addRepost(account);
            await postRepository.save(post2);

            //Original Post 2
            const post3 = await fixtureManager.createPost(account);

            // Get first page
            const firstPage = await postService.getOutboxForAccount(
                account.id,
                new Date().toISOString(),
                2,
            );

            expect(firstPage.items).toHaveLength(2);
            expect(firstPage.items[0].post.id).toBe(post3.id);
            expect(firstPage.items[0].type).toBe(OutboxType.Original);
            expect(firstPage.items[1].post.id).toBe(post2.id);
            expect(firstPage.items[1].type).toBe(OutboxType.Repost);
            expect(firstPage.nextCursor).toBeTruthy();

            // Get second page
            const secondPage = await postService.getOutboxForAccount(
                account.id,
                firstPage.nextCursor,
                2,
            );

            expect(secondPage.items).toHaveLength(1);
            expect(secondPage.items[0].post.id).toBe(post1.id);
            expect(secondPage.items[0].type).toBe(OutboxType.Original);
            expect(secondPage.nextCursor).toBeNull();
        });

        it('should continue from the repost date when a page ends with a repost of an older post', async () => {
            const [authorAccount2] =
                await fixtureManager.createInternalAccount();
            const oldPost = await fixtureManager.createPost(authorAccount2);

            const post1 = await fixtureManager.createPost(account);
            const post2 = await fixtureManager.createPost(account);

            oldPost.addRepost(account);
            await postRepository.save(oldPost);

            const post3 = await fixtureManager.createPost(account);

            const setPublishedAt = async (postId: number, date: string) => {
                await db('posts')
                    .where({ id: postId })
                    .update({ published_at: new Date(date) });
                await db('outboxes')
                    .where({
                        post_id: postId,
                        outbox_type: OutboxType.Original,
                    })
                    .update({ published_at: new Date(date) });
            };
            await setPublishedAt(oldPost.id!, '2020-01-01T00:00:00.000Z');
            await setPublishedAt(post1.id!, '2025-01-01T00:00:00.000Z');
            await setPublishedAt(post2.id!, '2025-01-02T00:00:00.000Z');
            await db('outboxes')
                .where({
                    account_id: account.id,
                    outbox_type: OutboxType.Repost,
                })
                .update({ published_at: new Date('2025-01-03T00:00:00.000Z') });
            await setPublishedAt(post3.id!, '2025-01-04T00:00:00.000Z');

            const firstPage = await postService.getOutboxForAccount(
                account.id,
                new Date().toISOString(),
                2,
            );

            expect(firstPage.items.map((item) => item.post.id)).toEqual([
                post3.id,
                oldPost.id,
            ]);
            expect(firstPage.nextCursor).toBe('2025-01-03T00:00:00.000Z');

            const secondPage = await postService.getOutboxForAccount(
                account.id,
                firstPage.nextCursor,
                2,
            );

            expect(secondPage.items.map((item) => item.post.id)).toEqual([
                post2.id,
                post1.id,
            ]);
            expect(secondPage.nextCursor).toBeNull();
        });

        it('should return the most recently added item first when items share a published date', async () => {
            const post1 = await fixtureManager.createPost(account);

            const [authorAccount2] =
                await fixtureManager.createInternalAccount();
            const post2 = await fixtureManager.createPost(authorAccount2);
            post2.addRepost(account);
            await postRepository.save(post2);

            const post3 = await fixtureManager.createPost(account);

            const sharedPublishedAt = new Date(Date.now() - 1000);
            await db('outboxes')
                .where({ account_id: account.id })
                .update({ published_at: sharedPublishedAt });

            const outbox = await postService.getOutboxForAccount(
                account.id,
                new Date().toISOString(),
                10,
            );

            expect(outbox.items.map((item) => item.post.id)).toEqual([
                post3.id,
                post2.id,
                post1.id,
            ]);
        });

        it('should return empty array for account with no posts', async () => {
            const [account] = await fixtureManager.createInternalAccount();

            const outbox = await postService.getOutboxForAccount(
                account.id,
                new Date().toISOString(),
                10,
            );

            expect(outbox.items).toHaveLength(0);
            expect(outbox.nextCursor).toBeNull();
        });

        it('includes replies with the post they answer', async () => {
            const [otherAccount] = await fixtureManager.createInternalAccount();
            const parent = await fixtureManager.createPost(otherAccount);
            const reply = await fixtureManager.createReply(account, parent);
            const original = await fixtureManager.createPost(account);
            await db('outboxes')
                .where({ post_id: reply.id })
                .update({ published_at: new Date(Date.now() - 60_000) });

            const outbox = await postService.getOutboxForAccount(
                account.id,
                null,
                10,
            );

            expect(
                outbox.items.map((item) => [
                    item.post.id,
                    item.type,
                    item.inReplyTo?.href ?? null,
                ]),
            ).toEqual([
                [original.id, OutboxType.Original, null],
                [reply.id, OutboxType.Reply, parent.apId.href],
            ]);
        });
    });

    describe('getOutboxItemCount', () => {
        it('should return correct count of posts for an account', async () => {
            await Promise.all([
                fixtureManager.createPost(account),
                fixtureManager.createPost(account),
                fixtureManager.createPost(account),
            ]);

            const count = await postService.getOutboxItemCount(account.id);

            expect(count).toBe(3);
        });

        it('counts replies', async () => {
            const [otherAccount] = await fixtureManager.createInternalAccount();
            const parent = await fixtureManager.createPost(otherAccount);
            await fixtureManager.createPost(account);
            await fixtureManager.createReply(account, parent);

            const count = await postService.getOutboxItemCount(account.id);

            expect(count).toBe(2);
        });

        it('should return zero for account with no posts', async () => {
            const [account] = await fixtureManager.createInternalAccount();

            const count = await postService.getOutboxItemCount(account.id);

            expect(count).toBe(0);
        });
    });

    describe('deleteByApId', () => {
        it('should delete a post successfully', async () => {
            const post = await fixtureManager.createPost(account);

            const result = await postService.deleteByApId(post.apId, account);

            expect(isError(result)).toBe(false);

            // Verify the post is marked as deleted in the database
            const savedPost = await postRepository.getById(post.id!);
            expect(savedPost).not.toBeNull();
            expect(Post.isDeleted(savedPost!)).toBe(true);

            // Verify deleted_at is set in the database
            const rowInDb = await db('posts')
                .where({ id: post.id })
                .select('deleted_at')
                .first();
            expect(rowInDb.deleted_at).not.toBeNull();
        });

        it('should return error when trying to delete a non existent post', async () => {
            vi.mocked(lookupObject).mockResolvedValue(null);

            const nonExistentPostUrl = new URL(
                'https://example.com/posts/nonexistent123',
            );

            const result = await postService.deleteByApId(
                nonExistentPostUrl,
                account,
            );

            if (!isError(result)) {
                throw new Error('Expected result to be an error');
            }

            expect(getError(result)).toBe('upstream-error');
        });

        it("should return error when trying to delete someone else's post", async () => {
            const [otherAccount] = await fixtureManager.createInternalAccount();
            const otherPost = await fixtureManager.createPost(otherAccount);

            const result = await postService.deleteByApId(
                otherPost.apId,
                account,
            );

            if (!isError(result)) {
                throw new Error('Expected result to be an error');
            }

            expect(getError(result)).toBe('not-author');

            // Verify the post is not deleted
            const savedPost = await postRepository.getById(otherPost.id!);
            expect(savedPost).not.toBeNull();
            expect(Post.isDeleted(savedPost!)).toBe(false);
        });

        it('should handle deleting an external post', async () => {
            const externalAccount =
                await fixtureManager.createExternalAccount();
            const externalPost =
                await fixtureManager.createPost(externalAccount);

            // Delete the external post
            const result = await postService.deleteByApId(
                externalPost.apId,
                externalAccount,
            );

            expect(isError(result)).toBe(false);

            const savedPost = await postRepository.getById(externalPost.id!);
            expect(savedPost).not.toBeNull();
            expect(Post.isDeleted(savedPost!)).toBe(true);

            // Verify deleted_at is set in the database
            const rowInDb = await db('posts')
                .where({ id: externalPost.id })
                .select('deleted_at')
                .first();
            expect(rowInDb.deleted_at).not.toBeNull();
        });

        it('should handle deleting a reply post', async () => {
            const originalPost = await fixtureManager.createPost(account);

            const result = await postService.createReply(
                account,
                'This is a reply to delete',
                originalPost.apId,
            );

            if (isError(result)) {
                throw new Error('Reply creation should not be an error');
            }

            const reply = getValue(result);

            // Delete the reply
            const deleteResult = await postService.deleteByApId(
                reply.apId,
                account,
            );

            if (isError(deleteResult)) {
                throw new Error('Delete result should not be an error');
            }

            const success = getValue(deleteResult);
            expect(success).toBe(true);

            const savedReply = await postRepository.getById(reply.id!);
            expect(savedReply).not.toBeNull();
            expect(Post.isDeleted(savedReply!)).toBe(true);

            // Verify deleted_at is set in the database
            const rowInDb = await db('posts')
                .where({ id: reply.id })
                .select('deleted_at')
                .first();
            expect(rowInDb.deleted_at).not.toBeNull();
        });
    });

    describe('updateByApId', () => {
        it('should update a post successfully', async () => {
            const post = await fixtureManager.createPost(account);

            const updateParams = {
                title: PostTitle.parse('Updated Title'),
                content: '<p>Updated content</p>',
                excerpt: PostSummary.parse('Updated excerpt'),
                summary: PostSummary.parse('Updated summary'),
                imageUrl: new URL('https://example.com/updated-image.jpg'),
                url: new URL('https://example.com/updated-url'),
                metadata: {
                    ghostAuthors: [
                        { name: 'Updated Author', profile_image: null },
                    ],
                },
            };

            const result = await postService.updateByApId(
                post.apId,
                account,
                updateParams,
            );

            if (isError(result)) {
                throw new Error('Result should not be an error');
            }

            const updatedPost = getValue(result);
            expect(updatedPost.title).toBe(updateParams.title);
            expect(updatedPost.content).toBe(updateParams.content);
            expect(updatedPost.excerpt).toBe(updateParams.excerpt);
            expect(updatedPost.summary).toBe(updateParams.summary);
            expect(updatedPost.imageUrl?.href).toBe(updateParams.imageUrl.href);
            expect(updatedPost.url.href).toBe(updateParams.url.href);
            expect(updatedPost.metadata).toEqual(updateParams.metadata);
        });

        it('should return post without updating when no changes are made', async () => {
            const post = await fixtureManager.createPost(account);

            const updateParams = {
                title: post.title,
                content: post.content,
                excerpt: post.excerpt,
                summary: post.summary,
                imageUrl: post.imageUrl,
                url: post.url,
                metadata: post.metadata,
            };

            const result = await postService.updateByApId(
                post.apId,
                account,
                updateParams,
            );

            if (isError(result)) {
                throw new Error('Result should not be an error');
            }

            const updatedPost = getValue(result);
            expect(updatedPost.id).toBe(post.id);
            expect(updatedPost.title).toBe(post.title);
            expect(updatedPost.content).toBe(post.content);
        });

        it('should return error when post is not found', async () => {
            const nonExistentPostUrl = new URL(
                'https://example.com/posts/nonexistent',
            );

            const updateParams = {
                title: PostTitle.parse('Updated Title'),
                content: '<p>Updated content</p>',
                excerpt: PostSummary.parse('Updated excerpt'),
                summary: PostSummary.parse('Updated summary'),
                imageUrl: new URL('https://example.com/updated-image.jpg'),
                url: new URL('https://example.com/updated-url'),
                metadata: {
                    ghostAuthors: [
                        { name: 'Updated Author', profile_image: null },
                    ],
                },
            };

            const result = await postService.updateByApId(
                nonExistentPostUrl,
                account,
                updateParams,
            );

            if (!isError(result)) {
                throw new Error('Expected result to be an error');
            }

            expect(getError(result)).toBe('post-not-found');
        });

        it('should return error when account is not the author', async () => {
            const [otherAccount] = await fixtureManager.createInternalAccount();
            const otherPost = await fixtureManager.createPost(otherAccount);

            const updateParams = {
                title: PostTitle.parse('Updated Title'),
                content: '<p>Updated content</p>',
                excerpt: PostSummary.parse('Updated excerpt'),
                summary: PostSummary.parse('Updated summary'),
                imageUrl: new URL('https://example.com/updated-image.jpg'),
                url: new URL('https://example.com/updated-url'),
                metadata: {
                    ghostAuthors: [
                        { name: 'Updated Author', profile_image: null },
                    ],
                },
            };

            const result = await postService.updateByApId(
                otherPost.apId,
                account,
                updateParams,
            );

            if (!isError(result)) {
                throw new Error('Expected result to be an error');
            }

            expect(getError(result)).toBe('not-author');

            // Verify the post was not updated
            const savedPost = await postRepository.getById(otherPost.id!);
            expect(savedPost).not.toBeNull();
            expect(savedPost!.title).toBe(otherPost.title);
            expect(savedPost!.content).toBe(otherPost.content);
        });

        it('should handle null values in update params', async () => {
            const post = await fixtureManager.createPost(account);

            const updateParams = {
                title: null,
                content: null,
                excerpt: null,
                summary: null,
                imageUrl: null,
                url: new URL('https://example.com/updated-url'),
                metadata: null,
            };

            const result = await postService.updateByApId(
                post.apId,
                account,
                updateParams,
            );

            if (isError(result)) {
                throw new Error('Result should not be an error');
            }

            const updatedPost = getValue(result);
            expect(updatedPost.title).toBeNull();
            expect(updatedPost.content).toBeNull();
            expect(updatedPost.excerpt).toBeNull();
            expect(updatedPost.summary).toBeNull();
            expect(updatedPost.imageUrl).toBeNull();
            expect(updatedPost.url.href).toBe(updateParams.url.href);
            expect(updatedPost.metadata).toBeNull();
        });
    });
});
