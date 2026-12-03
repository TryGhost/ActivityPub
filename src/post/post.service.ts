import { quoteInteraction } from '@fedify/interaction-controls';
import {
    Article,
    type DocumentLoader,
    Mention as FedifyMention,
    lookupObject,
    Note,
} from '@fedify/vocab';
import type { Logger } from '@logtape/logtape';
import { mapAsync } from 'es-toolkit/array';

import type { Account } from '@/account/account.entity';
import type { AccountService } from '@/account/account.service';
import type { FedifyContextFactory } from '@/activitypub/fedify-context.factory';
import type { FedifyContext } from '@/app';
import {
    error,
    exhaustiveCheck,
    getError,
    getValue,
    isError,
    ok,
    type Result,
} from '@/core/result';
import { parseURL } from '@/core/url';
import { getFedifyObjectForPost } from '@/helpers/activitypub/activity';
import {
    getLikeCountFromRemote,
    getRepostCountFromRemote,
    lookupActorProfile,
} from '@/lookup-helpers';
import type { ModerationService } from '@/moderation/moderation.service';
import { ContentPreparer } from '@/post/content';
import {
    type ApprovedQuote,
    classifySummary,
    type ImageAttachment,
    type Mention,
    Post,
    type PostAttachment,
    PostType,
    type PostUpdateParams,
} from '@/post/post.entity';
import type { KnexPostRepository, Outbox } from '@/post/post.repository.knex';
import type { VerificationError } from '@/storage/adapters/storage-adapter';
import type { ImageStorageService } from '@/storage/image-storage.service';

type GetByApIdError = 'upstream-error' | 'not-a-post' | 'missing-author';

type InteractionError = 'cannot-interact';

type RepostError = GetByApIdError | 'already-reposted' | InteractionError;

export type DeletePostError = GetByApIdError | 'not-author';

type UpdatePostError = 'post-not-found' | 'not-author';

export type CreateQuoteError =
    | VerificationError
    | GetByApIdError
    | InteractionError
    | 'quote-not-allowed';

export type QuoteResponseError =
    | { type: 'post-not-found'; postApId: URL }
    | { type: 'quote-not-pending'; postApId: URL }
    | { type: 'not-quoted-author'; actorApId: URL }
    | { type: 'authorization-unverified'; failure: string };

/** The quoted author's answer to one of our QuoteRequests */
export interface QuoteResponse {
    /** Our quoting post (the request's `instrument`) */
    quotingApId: URL;
    /** The quoted post (the request's `object`) */
    quotedApId: URL;
    /** The actor that sent the Accept or Reject */
    actorApId: URL;
}

export const INTERACTION_COUNTS_NOT_FOUND = 'interaction-counts-not-found';
type UpdateInteractionCountsError =
    | 'post-not-found'
    | 'post-is-internal'
    | 'upstream-error'
    | 'not-a-post'
    | typeof INTERACTION_COUNTS_NOT_FOUND;

export class PostService {
    constructor(
        private readonly postRepository: KnexPostRepository,
        private readonly accountService: AccountService,
        private readonly fedifyContextFactory: FedifyContextFactory,
        private readonly imageStorageService: ImageStorageService,
        private readonly moderationService: ModerationService,
        private readonly logger: Logger,
    ) {}

    /**
     * Get the attachments for a post
     *
     * @param attachments
     */
    private async getPostAttachments(
        foundObject: Note | Article,
    ): Promise<PostAttachment[]> {
        const attachments = foundObject.getAttachments();
        const postAttachments: PostAttachment[] = [];

        for await (const attachment of attachments) {
            if (attachment instanceof Object) {
                const attachmentList = Array.isArray(attachment)
                    ? attachment
                    : [attachment].filter((a) => a !== undefined);
                for (const a of attachmentList) {
                    const attachmentJson = await a.toJsonLd();
                    let url: URL | null;
                    let mediaType: string | null;
                    if (Array.isArray(attachmentJson.url)) {
                        if (attachmentJson.url.length === 0) {
                            // no usable URL – skip this attachment
                            continue;
                        }
                        // attachments can have multiple urls, we need to handle this. For now we are using the first one.
                        url = parseURL(attachmentJson.url[0].href);
                        mediaType = attachmentJson.url[0].mediaType;
                    } else {
                        url = parseURL(attachmentJson.url);
                        mediaType = attachmentJson.mediaType;
                    }
                    if (!url) {
                        this.logger.error(
                            `Failed to parse URL for attachment for post ${foundObject.id}`,
                        );
                        continue;
                    }
                    postAttachments.push({
                        type: attachmentJson.type,
                        mediaType,
                        name: attachmentJson.name,
                        url,
                    });
                }
            }
        }
        return postAttachments;
    }

    /**
     * Get the post that `object` quotes, but only when its author approved the
     * quote with a QuoteAuthorization (FEP-044f). Unapproved quotes are stored
     * as plain posts; their content keeps the inline "RE:" link the quoting
     * server adds for clients without quote support.
     *
     * The quoted post is stored without resolving its own quote. That limits
     * the lookup to one level and rules out cycles.
     */
    private async getApprovedQuote(
        object: Note | Article,
        context: FedifyContext,
        documentLoader: DocumentLoader,
    ): Promise<ApprovedQuote | null> {
        if (!object.quoteId) {
            return null;
        }

        if (!object.quoteAuthorizationId) {
            this.logger.info('Ignoring quote without authorization', {
                postApId: object.id?.href,
                quoteApId: object.quoteId.href,
            });
            return null;
        }

        const quotedResult = await this.getByApId(object.quoteId, {
            resolveQuote: false,
        });
        if (isError(quotedResult)) {
            this.logger.info('Failed to get quoted post', {
                postApId: object.id?.href,
                quoteApId: object.quoteId.href,
                error: getError(quotedResult),
            });
            return null;
        }

        const quoted = getValue(quotedResult);
        if (Post.isDeleted(quoted)) {
            return null;
        }

        const verification = await quoteInteraction.verifyAuthorization(
            context,
            {
                authorization: object.quoteAuthorizationId,
                interactingObject: object,
                interactionTarget: quoted.apId,
                attributedTo: quoted.author.apId,
                documentLoader,
            },
        );
        if (!verification.verified) {
            this.logger.info('Quote authorization failed verification', {
                postApId: object.id?.href,
                quoteApId: object.quoteId.href,
                failure: verification.failure.type,
            });
            return null;
        }

        return { post: quoted, authorization: verification.authorizationId };
    }

    /**
     * Attach a quote that its author approved after we stored the quoting
     * post. Mastodon sends the `Create` while the quote is still pending and
     * an `Update` with the `quoteAuthorization` once it is approved.
     *
     * Only the quote is taken from the update; other edits are ignored.
     */
    async attachApprovedQuote(object: Note | Article): Promise<void> {
        if (!object.id || !object.quoteId) {
            return;
        }

        const post = await this.postRepository.getByApId(object.id);
        if (!post || post.quote !== null || Post.isDeleted(post)) {
            return;
        }

        if (object.attributionId?.href !== post.author.apId.href) {
            return;
        }

        const context = this.fedifyContextFactory.getFedifyContext();
        const documentLoader = await context.getDocumentLoader({
            identifier: 'index',
        });

        const approvedQuote = await this.getApprovedQuote(
            object,
            context,
            documentLoader,
        );
        if (!approvedQuote) {
            return;
        }

        post.setQuote(approvedQuote);
        await this.postRepository.save(post);
    }

    private async getMentionedAccounts(
        object: Note | Article,
    ): Promise<Mention[]> {
        const mentionTags: { href: URL; name: string }[] = [];
        for await (const tag of object.getTags()) {
            if (tag instanceof FedifyMention && tag.href && tag.name) {
                mentionTags.push({ href: tag.href, name: tag.name.toString() });
            }
        }

        const results = await mapAsync(
            mentionTags,
            async (tag): Promise<Mention | null> => {
                try {
                    const accountResult =
                        await this.accountService.ensureByApId(tag.href);
                    if (isError(accountResult)) {
                        throw getError(accountResult);
                    }
                    return {
                        name: tag.name,
                        href: tag.href,
                        account: getValue(accountResult),
                    };
                } catch (err) {
                    this.logger.debug(
                        `Failed to lookup account for mention: ${tag.name}, error: ${err}`,
                    );
                    return null;
                }
            },
            { concurrency: 10 },
        );

        return results.filter((m): m is Mention => m !== null);
    }

    /**
     * Get a post by its ActivityPub ID.
     * TODO: Update to use error objects instead of string literals - @see ADR-0005
     */
    async getByApId(
        id: URL,
        { resolveQuote = true }: { resolveQuote?: boolean } = {},
    ): Promise<Result<Post, GetByApIdError>> {
        const post = await this.postRepository.getByApId(id);
        // Return the stored post as-is. Sensitive/content-warning (like
        // content and attachments) are classified at first ingest and not
        // refreshed from later remote Updates.
        if (post) {
            return ok(post);
        }

        const context = this.fedifyContextFactory.getFedifyContext();
        const documentLoader = await context.getDocumentLoader({
            identifier: 'index',
        });

        const foundObject = await lookupObject(id, { documentLoader });

        // If foundObject is null - we could not find anything for this URL
        // Error because could be upstream server issues and we want a retry
        if (foundObject === null) {
            return error('upstream-error');
        }

        // If we do find an Object, and it's not a Note or Article
        // we return null because we're unable to handle it.
        if (
            !(foundObject instanceof Note) &&
            !(foundObject instanceof Article)
        ) {
            return error('not-a-post');
        }

        const type =
            foundObject instanceof Note ? PostType.Note : PostType.Article;

        // We're also unable to handle objects without an author
        if (!foundObject.attributionId) {
            return error('missing-author');
        }

        const author = await this.accountService.getByApId(
            foundObject.attributionId,
        );

        if (author === null) {
            return error('missing-author');
        }

        let inReplyTo = null;
        if (foundObject.replyTargetId) {
            const found = await this.getByApId(foundObject.replyTargetId);
            if (isError(found)) {
                const error = getError(found);
                let errorMessage: string;
                switch (error) {
                    case 'upstream-error':
                        errorMessage = `Failed to fetch parent post for reply ${foundObject.id}, parent id : ${foundObject.replyTargetId}`;
                        break;
                    case 'not-a-post':
                        errorMessage = `Parent post for reply ${foundObject.id}, parent id : ${foundObject.replyTargetId}, is not an instance of Note or Article`;
                        break;
                    case 'missing-author':
                        errorMessage = `Parent post for reply ${foundObject.id}, parent id : ${foundObject.replyTargetId}, has no author`;
                        break;
                    default: {
                        exhaustiveCheck(error);
                    }
                }
                context.data.logger.error(errorMessage);
            } else {
                inReplyTo = getValue(found);
            }
        }

        const quote = resolveQuote
            ? await this.getApprovedQuote(foundObject, context, documentLoader)
            : null;

        const mentions = await this.getMentionedAccounts(foundObject);

        const sensitive = foundObject.sensitive === true;
        const { summary, contentWarning } = classifySummary(
            sensitive,
            foundObject.summary?.toString() ?? null,
        );

        const newlyCreatedPost = Post.createFromData(author, {
            type,
            title: foundObject.name?.toString(),
            summary,
            sensitive,
            contentWarning,
            content: foundObject.content?.toString(),
            imageUrl: foundObject.imageId,
            publishedAt: new Date(foundObject.published?.toString() || ''),
            url: foundObject.url instanceof URL ? foundObject.url : id,
            apId: id,
            inReplyTo,
            quote,
            mentions,
            attachments: await this.getPostAttachments(foundObject),
        });

        await this.postRepository.save(newlyCreatedPost);

        return ok(newlyCreatedPost);
    }

    /**
     * Check if a post is liked by an account
     *
     * @param postId ID of the post to check
     * @param accountId ID of the account to check
     * @returns True if the post is liked by the account, false otherwise
     */
    async isLikedByAccount(postId: number, accountId: number) {
        return this.postRepository.isLikedByAccount(postId, accountId);
    }

    /**
     * Check if a post is reposted by an account
     *
     * @param postId ID of the post to check
     * @param accountId ID of the account to check
     * @returns True if the post is reposted by the account, false otherwise
     */
    async isRepostedByAccount(postId: number, accountId: number) {
        return this.postRepository.isRepostedByAccount(postId, accountId);
    }

    private async getMentionsFromContent(content: string): Promise<Mention[]> {
        const ctx = this.fedifyContextFactory.getFedifyContext();
        const mentions = ContentPreparer.parseMentions(content);
        const processedMentions: Mention[] = [];

        for (const mention of mentions) {
            let account: Account | null = null;
            const lookupResult = await lookupActorProfile(ctx, mention);
            if (isError(lookupResult)) {
                ctx.data.logger.debug(
                    `Failed to lookup apId for mention: ${mention}, error: ${getError(lookupResult)}`,
                );
                continue;
            }

            const accountResult = await this.accountService.ensureByApId(
                getValue(lookupResult),
            );
            if (isError(accountResult)) {
                ctx.data.logger.debug(
                    `Failed to lookup account for mention: ${mention}, error: ${getError(accountResult)}`,
                );
                continue;
            }
            account = getValue(accountResult);

            processedMentions.push({
                name: mention,
                href: account.url,
                account: account,
            });
        }

        return processedMentions;
    }

    async createNote(
        account: Account,
        content: string,
        images: ImageAttachment[] = [],
    ): Promise<Result<Post, VerificationError>> {
        for (const image of images) {
            const result = await this.imageStorageService.verifyFileUrl(
                image.url,
            );
            if (isError(result)) {
                return result;
            }
        }

        const mentions = await this.getMentionsFromContent(content);

        const post = Post.createNote(account, content, images, mentions);

        await this.postRepository.save(post);

        return ok(post);
    }

    async createReply(
        account: Account,
        content: string,
        inReplyToId: URL,
        images: ImageAttachment[] = [],
    ): Promise<
        Result<Post, VerificationError | GetByApIdError | InteractionError>
    > {
        for (const image of images) {
            const result = await this.imageStorageService.verifyFileUrl(
                image.url,
            );
            if (isError(result)) {
                return result;
            }
        }

        const mentions = await this.getMentionsFromContent(content);

        const inReplyToResult = await this.getByApId(inReplyToId);

        if (isError(inReplyToResult)) {
            return inReplyToResult;
        }

        const inReplyTo = getValue(inReplyToResult);

        const canInteract = await this.moderationService.canInteractWithAccount(
            account.id,
            inReplyTo.author.id,
        );

        if (!canInteract) {
            return error('cannot-interact');
        }

        const post = Post.createReply(
            account,
            content,
            inReplyTo,
            images,
            mentions,
        );

        await this.postRepository.save(post);

        return ok(post);
    }

    /**
     * Create a note that quotes another post (FEP-044f). The quote starts
     * out pending: publishing the note sends the quoted author a
     * QuoteRequest, and the quote is approved or dropped by their answer.
     */
    async createQuote(
        account: Account,
        content: string,
        quotedApId: URL,
        images: ImageAttachment[] = [],
    ): Promise<Result<Post, CreateQuoteError>> {
        for (const image of images) {
            const result = await this.imageStorageService.verifyFileUrl(
                image.url,
            );
            if (isError(result)) {
                return result;
            }
        }

        const quotedResult = await this.getByApId(quotedApId);
        if (isError(quotedResult)) {
            return quotedResult;
        }
        const quoted = getValue(quotedResult);

        if (Post.isDeleted(quoted)) {
            return error('not-a-post');
        }

        const canInteract = await this.moderationService.canInteractWithAccount(
            account.id,
            quoted.author.id,
        );
        if (!canInteract) {
            return error('cannot-interact');
        }

        const policyResult = await this.evaluateQuotePolicy(account, quoted);
        if (isError(policyResult)) {
            return policyResult;
        }

        const mentions = await this.getMentionsFromContent(content);

        const post = Post.createNote(
            account,
            content,
            images,
            mentions,
            quoted,
        );

        await this.postRepository.save(post);

        return ok(post);
    }

    /**
     * Check the quoted post's published `canQuote` policy before quoting it,
     * so we don't publish quotes that its author can never approve. Posts
     * without a policy only allow their author to quote them.
     */
    private async evaluateQuotePolicy(
        account: Account,
        quoted: Post,
    ): Promise<Result<true, 'upstream-error' | 'quote-not-allowed'>> {
        const context = this.fedifyContextFactory.getFedifyContext();

        let subject: Note | Article;
        if (quoted.author.isInternal) {
            ({ fedifyObject: subject } = await getFedifyObjectForPost(
                quoted,
                context,
            ));
        } else {
            const documentLoader = await context.getDocumentLoader({
                identifier: 'index',
            });
            const found = await lookupObject(quoted.apId, { documentLoader });
            if (!(found instanceof Note) && !(found instanceof Article)) {
                return error('upstream-error');
            }
            subject = found;
        }

        const decision = await quoteInteraction.evaluatePolicy(context, {
            subject,
            requester: account.apId,
        });
        if (decision.result === 'denied') {
            this.logger.info('Quote denied by policy', {
                quotedApId: quoted.apId.href,
                reason: decision.reason.type,
            });
            return error('quote-not-allowed');
        }

        return ok(true);
    }

    /**
     * Verifies the authorization before saving. Saving sends our followers
     * an `Update` carrying it.
     */
    async approvePendingQuote(
        response: QuoteResponse,
        authorization: URL,
    ): Promise<Result<Post, QuoteResponseError>> {
        const pendingResult = await this.getPendingQuote(response);
        if (isError(pendingResult)) {
            return pendingResult;
        }
        const { post, quoted } = getValue(pendingResult);

        const context = this.fedifyContextFactory.getFedifyContext();
        const verification = await quoteInteraction.verifyAuthorization(
            context,
            {
                authorization,
                interactingObject: post.apId,
                interactionTarget: quoted.apId,
                attributedTo: quoted.author.apId,
                documentLoader: await context.getDocumentLoader({
                    identifier: 'index',
                }),
            },
        );
        if (!verification.verified) {
            return error({
                type: 'authorization-unverified',
                failure: verification.failure.type,
            });
        }

        post.approveQuote(verification.authorizationId);
        await this.postRepository.save(post);

        return ok(post);
    }

    /** Saving sends our followers an `Update` without the quote. */
    async rejectPendingQuote(
        response: QuoteResponse,
    ): Promise<Result<Post, QuoteResponseError>> {
        const pendingResult = await this.getPendingQuote(response);
        if (isError(pendingResult)) {
            return pendingResult;
        }
        const { post } = getValue(pendingResult);

        post.removeQuote();
        await this.postRepository.save(post);

        return ok(post);
    }

    private async getPendingQuote({
        quotingApId,
        quotedApId,
        actorApId,
    }: QuoteResponse): Promise<
        Result<{ post: Post; quoted: Post }, QuoteResponseError>
    > {
        const post = await this.postRepository.getByApId(quotingApId);
        if (!post || Post.isDeleted(post) || !post.author.isInternal) {
            return error({ type: 'post-not-found', postApId: quotingApId });
        }

        if (
            !post.quote ||
            !post.isQuotePending ||
            post.quote.apId.href !== quotedApId.href
        ) {
            return error({ type: 'quote-not-pending', postApId: quotingApId });
        }

        const quoted = await this.postRepository.getById(post.quote.id);
        if (!quoted) {
            return error({ type: 'post-not-found', postApId: quotedApId });
        }

        if (quoted.author.apId.href !== actorApId.href) {
            return error({ type: 'not-quoted-author', actorApId });
        }

        return ok({ post, quoted });
    }

    async likePost(
        account: Account,
        post: Post,
    ): Promise<Result<Post, InteractionError>> {
        const canInteract = await this.moderationService.canInteractWithAccount(
            account.id,
            post.author.id,
        );

        if (!canInteract) {
            return error('cannot-interact');
        }

        post.addLike(account);

        await this.postRepository.save(post);

        return ok(post);
    }

    async repostByApId(
        account: Account,
        postId: URL,
    ): Promise<Result<Post, RepostError>> {
        const postToRepostResult = await this.getByApId(postId);

        if (isError(postToRepostResult)) {
            return postToRepostResult;
        }

        const post = getValue(postToRepostResult);

        const canInteract = await this.moderationService.canInteractWithAccount(
            account.id,
            post.author.id,
        );

        if (!canInteract) {
            return error('cannot-interact');
        }

        // We know this is not `null` because it just came from the DB
        const reposted = await this.isRepostedByAccount(post.id!, account.id);

        if (reposted) {
            return error('already-reposted');
        }

        post.addRepost(account);

        await this.postRepository.save(post);

        return ok(post);
    }

    async updateInteractionCounts(
        post: Post,
    ): Promise<Result<Post, UpdateInteractionCountsError>> {
        if (post.isInternal) {
            return error('post-is-internal');
        }

        const context = this.fedifyContextFactory.getFedifyContext();
        const documentLoader = await context.getDocumentLoader({
            identifier: 'index',
        });
        const object = await lookupObject(post.apId, { documentLoader });

        if (object === null) {
            return error('upstream-error');
        }

        if (!(object instanceof Note) && !(object instanceof Article)) {
            return error('not-a-post');
        }

        const likeCount = await getLikeCountFromRemote(object);
        const repostCount = await getRepostCountFromRemote(object);

        if (likeCount === null && repostCount === null) {
            return error(INTERACTION_COUNTS_NOT_FOUND);
        }

        const shouldUpdateLikeCount =
            likeCount !== null && likeCount !== post.likeCount;
        const shouldUpdateRepostCount =
            repostCount !== null && repostCount !== post.repostCount;

        if (!shouldUpdateLikeCount && !shouldUpdateRepostCount) {
            return ok(post);
        }

        if (shouldUpdateLikeCount) {
            post.setLikeCount(likeCount);
        }

        if (shouldUpdateRepostCount) {
            post.setRepostCount(repostCount);
        }

        await this.postRepository.save(post);
        return ok(post);
    }

    async getOutboxForAccount(
        accountId: number,
        cursor: string | null,
        pageSize: number,
    ): Promise<Outbox> {
        return this.postRepository.getOutboxForAccount(
            accountId,
            cursor,
            pageSize,
        );
    }

    async getOutboxItemCount(accountId: number): Promise<number> {
        return this.postRepository.getOutboxItemCount(accountId);
    }

    async deleteByApId(
        apId: URL,
        account: Account,
    ): Promise<Result<boolean, DeletePostError>> {
        const postResult = await this.getByApId(apId);
        if (isError(postResult)) {
            return postResult;
        }
        const post = getValue(postResult);
        if (post.author.uuid !== account.uuid) {
            return error('not-author');
        }
        post.delete(account);
        await this.postRepository.save(post);
        return ok(true);
    }

    async updateByApId(
        apId: URL,
        account: Account,
        params: PostUpdateParams,
    ): Promise<Result<Post, UpdatePostError>> {
        const post = await this.postRepository.getByApId(apId);
        if (post === null) {
            return error('post-not-found');
        }
        if (post.author.uuid !== account.uuid) {
            return error('not-author');
        }
        if (
            post.title !== params.title ||
            post.content !== params.content ||
            post.excerpt !== params.excerpt ||
            post.summary !== params.summary ||
            post.imageUrl?.href !== params.imageUrl?.href ||
            post.url.href !== params.url.href ||
            JSON.stringify(post.metadata) !== JSON.stringify(params.metadata)
        ) {
            post.update(account, params);
            await this.postRepository.save(post);
        }

        return ok(post);
    }
}
