import { beforeEach, describe, expect, it, type Mock, vi } from 'vitest';

import {
    Accept,
    Note,
    QuoteAuthorization,
    QuoteRequest,
    Reject,
} from '@fedify/vocab';

import type { Account } from '@/account/account.entity';
import type { AccountService } from '@/account/account.service';
import type { FedifyContext } from '@/app';
import { ok } from '@/core/result';
import type { ModerationService } from '@/moderation/moderation.service';
import { Audience, Post, PostType } from '@/post/post.entity';
import type { PostService } from '@/post/post.service';
import {
    createTestExternalAccount,
    createTestInternalAccount,
} from '@/test/account-entity-test-helpers';
import { mockGetObjectUri } from '@/test/fedify-context-test-helpers';
import { QuoteRequestHandler } from './quote-request.handler';

describe('QuoteRequestHandler', () => {
    let ourAccount: Account;
    let requesterAccount: Account;
    let globaldb: Map<string, unknown>;
    let sendActivity: Mock;
    let postService: PostService;
    let accountService: AccountService;
    let moderationService: ModerationService;
    let ctx: FedifyContext;
    let handler: QuoteRequestHandler;

    const requesterApId = new URL('https://remote.test/users/alice');
    const quoteApId = new URL('https://remote.test/users/alice/statuses/1');

    function buildQuoteRequest(
        quotedPost: Post,
        quoteOverrides: { quote?: URL; attribution?: URL } = {},
    ) {
        return new QuoteRequest({
            id: new URL('https://remote.test/users/alice/statuses/1/quote'),
            actor: requesterApId,
            object: quotedPost.apId,
            instrument: new Note({
                id: quoteApId,
                attribution: quoteOverrides.attribution ?? requesterApId,
                content: 'Look at this',
                quote: quoteOverrides.quote ?? quotedPost.apId,
            }),
        });
    }

    function givenOurPost(post: Post) {
        vi.mocked(postService.getByApId).mockResolvedValue(ok(post));
    }

    function getSentActivity() {
        expect(sendActivity).toHaveBeenCalledTimes(1);
        return sendActivity.mock.calls[0][2];
    }

    beforeEach(async () => {
        ourAccount = await createTestInternalAccount(1, {
            host: new URL('https://our.test'),
            username: 'index',
            name: 'Our Site',
            bio: null,
            url: null,
            avatarUrl: null,
            bannerImageUrl: null,
            customFields: null,
        });

        requesterAccount = await createTestExternalAccount(2, {
            username: 'alice',
            name: 'Alice',
            bio: null,
            url: null,
            avatarUrl: null,
            bannerImageUrl: null,
            customFields: null,
            apId: requesterApId,
            apFollowers: null,
            apInbox: new URL('https://remote.test/users/alice/inbox'),
        });

        globaldb = new Map();
        sendActivity = vi.fn();

        postService = {
            getByApId: vi.fn(),
        } as unknown as PostService;

        accountService = {
            ensureByApId: vi.fn().mockResolvedValue(ok(requesterAccount)),
        } as unknown as AccountService;

        moderationService = {
            canInteractWithAccount: vi.fn().mockResolvedValue(true),
        } as unknown as ModerationService;

        ctx = {
            data: {
                logger: { debug: vi.fn(), info: vi.fn() },
                globaldb: {
                    set: vi.fn(async (key: string[], value: unknown) => {
                        globaldb.set(key[0], value);
                    }),
                },
            },
            getObjectUri: mockGetObjectUri(),
            parseUri: vi.fn((uri: URL | null) =>
                uri?.hostname === 'our.test'
                    ? { type: 'object', class: Note, values: { id: 'x' } }
                    : null,
            ),
            sendActivity,
        } as unknown as FedifyContext;

        handler = new QuoteRequestHandler(
            postService,
            accountService,
            moderationService,
        );
    });

    it('accepts quotes of a public post with a dereferenceable authorization', async () => {
        const post = Post.createNote(ourAccount, 'Hello');
        givenOurPost(post);
        const quoteRequest = buildQuoteRequest(post);

        await handler.handle(ctx, quoteRequest);

        const accept = getSentActivity();
        expect(accept).toBeInstanceOf(Accept);
        expect(accept.actorId).toEqual(ourAccount.apId);
        expect(accept.objectId).toEqual(quoteRequest.id);
        expect(sendActivity.mock.calls[0][0]).toEqual({ username: 'index' });
        expect(sendActivity.mock.calls[0][1]).toEqual({
            id: requesterAccount.apId,
            inboxId: requesterAccount.apInbox,
        });

        const authorizationId: URL = accept.resultId;
        expect(authorizationId).not.toBeNull();
        expect(globaldb.has(accept.id.href)).toBe(true);

        const authorization = await QuoteAuthorization.fromJsonLd(
            globaldb.get(authorizationId.href),
        );
        expect(authorization.id).toEqual(authorizationId);
        expect(authorization.attributionId).toEqual(ourAccount.apId);
        expect(authorization.interactingObjectId).toEqual(quoteApId);
        expect(authorization.interactionTargetId).toEqual(post.apId);
    });

    it('accepts quotes of public posts created before quote support', async () => {
        // createFromData is how posts are rebuilt from existing data
        const post = Post.createFromData(ourAccount, {
            type: PostType.Note,
            audience: Audience.Public,
            content: 'Hello',
        });
        givenOurPost(post);

        await handler.handle(ctx, buildQuoteRequest(post));

        expect(getSentActivity()).toBeInstanceOf(Accept);
    });

    it('rejects quotes of posts that are not public', async () => {
        const post = Post.createFromData(ourAccount, {
            type: PostType.Note,
            audience: Audience.FollowersOnly,
            content: 'Hello',
        });
        givenOurPost(post);
        const quoteRequest = buildQuoteRequest(post);

        await handler.handle(ctx, quoteRequest);

        const reject = getSentActivity();
        expect(reject).toBeInstanceOf(Reject);
        expect(reject.objectId).toEqual(quoteRequest.id);
        expect([...globaldb.keys()]).toEqual([reject.id.href]);
    });

    it('rejects quotes from accounts we cannot interact with', async () => {
        const post = Post.createNote(ourAccount, 'Hello');
        givenOurPost(post);
        vi.mocked(moderationService.canInteractWithAccount).mockResolvedValue(
            false,
        );

        await handler.handle(ctx, buildQuoteRequest(post));

        expect(moderationService.canInteractWithAccount).toHaveBeenCalledWith(
            requesterAccount.id,
            ourAccount.id,
        );
        expect(getSentActivity()).toBeInstanceOf(Reject);
    });

    it('ignores requests whose quote does not quote our post', async () => {
        const post = Post.createNote(ourAccount, 'Hello');
        givenOurPost(post);

        await handler.handle(
            ctx,
            buildQuoteRequest(post, {
                quote: new URL(
                    'https://our.test/.ghost/activitypub/note/other',
                ),
            }),
        );

        expect(sendActivity).not.toHaveBeenCalled();
        expect(globaldb.size).toBe(0);
    });

    it('ignores requests for a quote written by someone other than the requester', async () => {
        const post = Post.createNote(ourAccount, 'Hello');
        givenOurPost(post);

        await handler.handle(
            ctx,
            buildQuoteRequest(post, {
                attribution: new URL('https://remote.test/users/mallory'),
            }),
        );

        expect(sendActivity).not.toHaveBeenCalled();
        expect(globaldb.size).toBe(0);
    });

    it('ignores requests for objects that are not ours', async () => {
        const post = Post.createNote(ourAccount, 'Hello');
        const quoteRequest = buildQuoteRequest(post).clone({
            object: new URL('https://elsewhere.test/notes/1'),
        });

        await handler.handle(ctx, quoteRequest);

        expect(postService.getByApId).not.toHaveBeenCalled();
        expect(sendActivity).not.toHaveBeenCalled();
    });

    it('ignores requests for deleted posts', async () => {
        const post = Post.createNote(ourAccount, 'Hello');
        post.delete(ourAccount);
        givenOurPost(post);

        await handler.handle(ctx, buildQuoteRequest(post));

        expect(sendActivity).not.toHaveBeenCalled();
    });
});
