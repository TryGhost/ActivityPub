import {
    type Accept,
    type Activity,
    QuoteRequest,
    type Reject,
} from '@fedify/vocab';

import type { FedifyContext } from '@/app';
import { getError, isError } from '@/core/result';
import type { PostService, QuoteResponse } from '@/post/post.service';

/**
 * Handles the quoted author's answer to a QuoteRequest we sent for one of
 * our quotes (FEP-044f): an Accept carrying a QuoteAuthorization approves
 * the quote, a Reject drops it.
 */
export class QuoteResponseHandler {
    constructor(private readonly postService: PostService) {}

    /** Whether `activity` answers a QuoteRequest that we sent */
    static isQuoteResponse(ctx: FedifyContext, activity: Activity) {
        if (!activity.objectId) {
            return false;
        }

        const parsed = ctx.parseUri(activity.objectId);
        return parsed?.type === 'object' && parsed.class === QuoteRequest;
    }

    async handleAccept(ctx: FedifyContext, accept: Accept) {
        const logger = ctx.data.logger;

        const response = await this.getQuoteResponse(ctx, accept);
        if (!response) {
            return;
        }

        if (!accept.resultId) {
            logger.info('Quote Accept has no authorization', {
                acceptId: accept.id?.href,
            });
            return;
        }

        const result = await this.postService.approvePendingQuote(
            response,
            accept.resultId,
        );
        if (isError(result)) {
            logger.info('Ignoring quote Accept', {
                acceptId: accept.id?.href,
                error: getError(result),
            });
        }
    }

    async handleReject(ctx: FedifyContext, reject: Reject) {
        const response = await this.getQuoteResponse(ctx, reject);
        if (!response) {
            return;
        }

        const result = await this.postService.rejectPendingQuote(response);
        if (isError(result)) {
            ctx.data.logger.info('Ignoring quote Reject', {
                rejectId: reject.id?.href,
                error: getError(result),
            });
        }
    }

    /**
     * Read the quoting and quoted posts from our stored copy of the request,
     * not from whatever the response embeds
     */
    private async getQuoteResponse(
        ctx: FedifyContext,
        activity: Accept | Reject,
    ): Promise<QuoteResponse | null> {
        const logger = ctx.data.logger;

        if (!activity.objectId || !activity.actorId) {
            logger.debug('Quote response missing object or actor');
            return null;
        }

        const stored = await ctx.data.globaldb.get([activity.objectId.href]);
        if (!stored) {
            logger.debug('Quote response for a request we did not send', {
                requestId: activity.objectId.href,
            });
            return null;
        }

        const request = await QuoteRequest.fromJsonLd(stored);
        if (!request.instrumentId || !request.objectId) {
            return null;
        }

        return {
            quotingApId: request.instrumentId,
            quotedApId: request.objectId,
            actorApId: activity.actorId,
        };
    }
}
