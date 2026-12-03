import { quoteInteraction } from '@fedify/interaction-controls';
import {
    Accept,
    Article,
    Note,
    QuoteAuthorization,
    type QuoteRequest,
    Reject,
} from '@fedify/vocab';
import { v4 as uuidv4 } from 'uuid';

import type { Account } from '@/account/account.entity';
import type { AccountService } from '@/account/account.service';
import type { FedifyContext } from '@/app';
import { getValue, isError } from '@/core/result';
import { getFedifyObjectForPost } from '@/helpers/activitypub/activity';
import type { ModerationService } from '@/moderation/moderation.service';
import { Post } from '@/post/post.entity';
import type { PostService } from '@/post/post.service';

/**
 * Answers FEP-044f quote requests for our posts. Requests are approved
 * automatically when the post's published policy allows it and the requester
 * is not blocked, and rejected otherwise. There is no manual approval.
 */
export class QuoteRequestHandler {
    constructor(
        private readonly postService: PostService,
        private readonly accountService: AccountService,
        private readonly moderationService: ModerationService,
    ) {}

    async handle(ctx: FedifyContext, quoteRequest: QuoteRequest) {
        const logger = ctx.data.logger;

        if (!quoteRequest.id || !quoteRequest.objectId) {
            logger.debug('QuoteRequest missing id or object, exit early');
            return;
        }

        const parsed = ctx.parseUri(quoteRequest.objectId);
        if (
            parsed?.type !== 'object' ||
            (parsed.class !== Note && parsed.class !== Article)
        ) {
            logger.debug('QuoteRequest object is not one of our posts', {
                objectId: quoteRequest.objectId.href,
            });
            return;
        }

        const postResult = await this.postService.getByApId(
            quoteRequest.objectId,
        );
        if (isError(postResult)) {
            logger.debug('QuoteRequest object could not be found', {
                objectId: quoteRequest.objectId.href,
            });
            return;
        }
        const post = getValue(postResult);

        if (Post.isDeleted(post)) {
            logger.debug('QuoteRequest object has been deleted', {
                objectId: quoteRequest.objectId.href,
            });
            return;
        }

        // Verify and evaluate against the object exactly as we publish it, so
        // we enforce the policy that other servers see. Passing it in also
        // stops the verifier from fetching our own post over HTTP.
        const { fedifyObject } = await getFedifyObjectForPost(post, ctx);

        const verification = await quoteInteraction.verifyRequest(ctx, {
            // The clone can't inherit the FEP-ef61 portable object verifier.
            // Dropping it makes the clone refuse portable references instead
            // of trusting them, and silences Fedify's warning.
            request: quoteRequest.clone(
                { object: fedifyObject },
                { verifyPortableObject: undefined },
            ),
        });
        if (!verification.verified) {
            logger.info('QuoteRequest failed verification', {
                quoteRequestId: quoteRequest.id.href,
                failure: verification.failure.type,
            });
            return;
        }

        const requesterResult = await this.accountService.ensureByApId(
            verification.requester,
        );
        if (isError(requesterResult)) {
            logger.debug('QuoteRequest requester could not be resolved', {
                requester: verification.requester.href,
            });
            return;
        }
        const requester = getValue(requesterResult);

        const [decision, canInteract] = await Promise.all([
            quoteInteraction.evaluatePolicy(ctx, {
                subject: fedifyObject,
                requester: verification.requester,
            }),
            this.moderationService.canInteractWithAccount(
                requester.id,
                post.author.id,
            ),
        ]);

        if (decision.result !== 'automatic' || !canInteract) {
            logger.info('Rejecting QuoteRequest', {
                quoteRequestId: quoteRequest.id.href,
                decision: decision.result,
                canInteract,
            });

            await this.sendReject(ctx, quoteRequest, post, requester);
            return;
        }

        await this.sendAccept(
            ctx,
            quoteRequest,
            post,
            requester,
            verification.interactingObjectId,
        );
    }

    private async sendAccept(
        ctx: FedifyContext,
        quoteRequest: QuoteRequest,
        post: Post,
        requester: Account,
        quoteId: URL,
    ) {
        const authorization = quoteInteraction.createAuthorization({
            id: ctx.getObjectUri(QuoteAuthorization, { id: uuidv4() }),
            attributedTo: post.author.apId,
            interactingObject: quoteId,
            interactionTarget: post.apId,
        });

        const accept = quoteInteraction.createAccept({
            mode: 'polite',
            id: ctx.getObjectUri(Accept, { id: uuidv4() }),
            actor: post.author.apId,
            request: quoteRequest,
            authorization: authorization.id!,
            to: requester.apId,
        });

        // The authorization must stay dereferenceable: servers that display
        // the quote fetch it to check that we approved it
        await Promise.all([
            ctx.data.globaldb.set(
                [authorization.id!.href],
                await authorization.toJsonLd(),
            ),
            ctx.data.globaldb.set([accept.id!.href], await accept.toJsonLd()),
        ]);

        await ctx.sendActivity(
            { username: post.author.username },
            { id: requester.apId, inboxId: requester.apInbox },
            accept,
        );
    }

    private async sendReject(
        ctx: FedifyContext,
        quoteRequest: QuoteRequest,
        post: Post,
        requester: Account,
    ) {
        const reject = quoteInteraction.createReject({
            mode: 'polite',
            id: ctx.getObjectUri(Reject, { id: uuidv4() }),
            actor: post.author.apId,
            request: quoteRequest,
            to: requester.apId,
        });

        await ctx.data.globaldb.set([reject.id!.href], await reject.toJsonLd());

        await ctx.sendActivity(
            { username: post.author.username },
            { id: requester.apId, inboxId: requester.apInbox },
            reject,
        );
    }
}
