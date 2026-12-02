import { beforeEach, describe, expect, it, vi } from 'vitest';

import { Accept, Follow, Note, QuoteRequest, Reject } from '@fedify/vocab';

import type { FedifyContext } from '@/app';
import { ok } from '@/core/result';
import type { PostService } from '@/post/post.service';
import { QuoteResponseHandler } from './quote-response.handler';

describe('QuoteResponseHandler', () => {
    let globaldb: Map<string, unknown>;
    let postService: PostService;
    let ctx: FedifyContext;
    let handler: QuoteResponseHandler;

    const requestId = new URL(
        'https://our.test/.ghost/activitypub/quote-request/1',
    );
    const quotingApId = new URL('https://our.test/.ghost/activitypub/note/1');
    const quotedApId = new URL('https://remote.test/users/bob/statuses/1');
    const quotedAuthorApId = new URL('https://remote.test/users/bob');
    const authorizationId = new URL(
        'https://remote.test/users/bob/quote_authorizations/1',
    );

    async function givenWeSentTheRequest() {
        const request = new QuoteRequest({
            id: requestId,
            actor: new URL('https://our.test/.ghost/activitypub/users/index'),
            object: quotedApId,
            instrument: new Note({ id: quotingApId, quote: quotedApId }),
        });
        globaldb.set(requestId.href, await request.toJsonLd());
    }

    beforeEach(() => {
        globaldb = new Map();

        postService = {
            approvePendingQuote: vi.fn().mockResolvedValue(ok(undefined)),
            rejectPendingQuote: vi.fn().mockResolvedValue(ok(undefined)),
        } as unknown as PostService;

        ctx = {
            data: {
                logger: { debug: vi.fn(), info: vi.fn() },
                globaldb: {
                    get: vi.fn(async (key: string[]) => globaldb.get(key[0])),
                },
            },
            parseUri: vi.fn((uri: URL | null) =>
                uri?.href === requestId.href
                    ? {
                          type: 'object',
                          class: QuoteRequest,
                          values: { id: '1' },
                      }
                    : null,
            ),
        } as unknown as FedifyContext;

        handler = new QuoteResponseHandler(postService);
    });

    describe('isQuoteResponse', () => {
        it('recognises a response to one of our quote requests', () => {
            const accept = new Accept({
                actor: quotedAuthorApId,
                object: requestId,
            });

            expect(QuoteResponseHandler.isQuoteResponse(ctx, accept)).toBe(
                true,
            );
        });

        it('leaves other Accepts to the follow handler', () => {
            const accept = new Accept({
                actor: quotedAuthorApId,
                object: new Follow({
                    id: new URL('https://our.test/.ghost/activitypub/follow/1'),
                }),
            });

            expect(QuoteResponseHandler.isQuoteResponse(ctx, accept)).toBe(
                false,
            );
        });
    });

    it('approves the quote named in our stored request', async () => {
        await givenWeSentTheRequest();

        await handler.handleAccept(
            ctx,
            new Accept({
                actor: quotedAuthorApId,
                // A remote server could embed anything here; only the id counts
                object: new QuoteRequest({
                    id: requestId,
                    instrument: new URL('https://evil.test/note'),
                }),
                result: authorizationId,
            }),
        );

        expect(postService.approvePendingQuote).toHaveBeenCalledWith(
            { quotingApId, quotedApId, actorApId: quotedAuthorApId },
            authorizationId,
        );
    });

    it('ignores an Accept without an authorization', async () => {
        await givenWeSentTheRequest();

        await handler.handleAccept(
            ctx,
            new Accept({ actor: quotedAuthorApId, object: requestId }),
        );

        expect(postService.approvePendingQuote).not.toHaveBeenCalled();
    });

    it('ignores a response to a request we have no record of', async () => {
        await handler.handleAccept(
            ctx,
            new Accept({
                actor: quotedAuthorApId,
                object: requestId,
                result: authorizationId,
            }),
        );

        expect(postService.approvePendingQuote).not.toHaveBeenCalled();
    });

    it('rejects the quote named in our stored request', async () => {
        await givenWeSentTheRequest();

        await handler.handleReject(
            ctx,
            new Reject({ actor: quotedAuthorApId, object: requestId }),
        );

        expect(postService.rejectPendingQuote).toHaveBeenCalledWith({
            quotingApId,
            quotedApId,
            actorApId: quotedAuthorApId,
        });
    });
});
