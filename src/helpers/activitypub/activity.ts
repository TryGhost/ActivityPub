import { createHash, randomUUID } from 'node:crypto';

import {
    Announce,
    Article,
    Create,
    Note as FedifyNote,
    Image,
    InteractionPolicy,
    InteractionRule,
    Mention,
    PUBLIC_COLLECTION,
    Update,
} from '@fedify/vocab';

import type { Account } from '@/account/account.entity';
import { getAccountHandleHost } from '@/account/utils';
import type { FedifyContext } from '@/app';
import { Audience, type Post, PostType } from '@/post/post.entity';

function createPublicQuotePolicy(): InteractionPolicy {
    return new InteractionPolicy({
        canQuote: new InteractionRule({
            automaticApproval: PUBLIC_COLLECTION,
        }),
    });
}

/**
 * Builds the FEP-044f interaction policy advertised on a post. Public posts
 * let anyone quote them with automatic approval. Other posts carry no policy,
 * which other servers read as "only the author can quote".
 */
export function getInteractionPolicyForPost(
    post: Pick<Post, 'audience'>,
): InteractionPolicy | null {
    return post.audience === Audience.Public ? createPublicQuotePolicy() : null;
}

/**
 * Adds the quote policy to a stored Note or Article that predates quote
 * support, so older public posts are served with the same policy as new ones.
 * Public objects are the ones addressed to the Public collection.
 */
export function withInteractionPolicy<T extends FedifyNote | Article>(
    object: T | null,
): T | null {
    if (!object || object.interactionPolicy) {
        return object;
    }

    if (!object.toIds.some((id) => id.href === PUBLIC_COLLECTION.href)) {
        return object;
    }

    return object.clone({ interactionPolicy: createPublicQuotePolicy() }) as T;
}

export async function getFedifyObjectForPost(
    post: Post,
    ctx: FedifyContext,
    replyTarget: URL | null = null,
): Promise<{ fedifyObject: FedifyNote | Article; ccs: URL[] }> {
    let fedifyObject: FedifyNote | Article;
    let mentions: Mention[] = [];
    let ccs: URL[] = [];
    const updatedAt = post.updatedAt
        ? Temporal.Instant.from(post.updatedAt.toISOString())
        : Temporal.Instant.from(post.publishedAt.toISOString());

    if (post.type === PostType.Note) {
        mentions = post.mentions.map(
            (account) =>
                new Mention({
                    name: `@${account.username}@${getAccountHandleHost(account)}`,
                    href: account.apId,
                }),
        );
        ccs = [
            post.author.apFollowers,
            ...mentions.map((mention) => mention.href),
        ].filter((url) => url !== null);

        fedifyObject = new FedifyNote({
            id: post.apId,
            attribution: post.author.apId,
            content: post.content,
            replyTarget,
            summary: post.summary,
            published: Temporal.Instant.from(post.publishedAt.toISOString()),
            updated: updatedAt,
            attachments: post.attachments
                ? post.attachments
                      .filter((attachment) => attachment.type === 'Image')
                      .map(
                          (attachment) =>
                              new Image({
                                  url: attachment.url,
                                  name: attachment.name,
                              }),
                      )
                : undefined,
            tags: mentions,
            to: PUBLIC_COLLECTION,
            ccs: ccs,
            interactionPolicy: getInteractionPolicyForPost(post),
            // FEP-044f: the authorization is added once the quoted author
            // approves, and the quote is dropped if they reject it
            quote: post.quote?.apId ?? null,
            quoteAuthorization: post.quote?.authorization ?? null,
        });
    } else if (post.type === PostType.Article) {
        const preview = new FedifyNote({
            id: ctx.getObjectUri(FedifyNote, { id: String(post.id) }),
            content: post.excerpt,
        });
        ccs = post.author.apFollowers ? [post.author.apFollowers] : [];

        fedifyObject = new Article({
            id: post.apId,
            attribution: post.author.apId,
            name: post.title,
            summary: post.summary,
            content: post.content,
            image: post.imageUrl,
            published: Temporal.Instant.from(post.publishedAt.toISOString()),
            updated: updatedAt,
            preview,
            url: post.url,
            to: PUBLIC_COLLECTION,
            ccs: ccs,
            interactionPolicy: getInteractionPolicyForPost(post),
        });
    } else {
        throw new Error(`Unsupported post type: ${post.type}`);
    }
    return { fedifyObject, ccs };
}

export async function buildCreateActivityAndObjectFromPost(
    post: Post,
    ctx: FedifyContext,
    /** The post a reply answers, which the Post entity only knows by its database id */
    replyTarget: URL | null = null,
): Promise<{ createActivity: Create; fedifyObject: FedifyNote | Article }> {
    const { fedifyObject, ccs } = await getFedifyObjectForPost(
        post,
        ctx,
        replyTarget,
    );
    const createActivity = new Create({
        id: ctx.getObjectUri(Create, { id: post.uuid }),
        actor: post.author.apId,
        object: fedifyObject,
        to: PUBLIC_COLLECTION,
        ccs: ccs,
    });

    return {
        createActivity,
        fedifyObject,
    };
}

export async function buildUpdateActivityAndObjectFromPost(
    post: Post,
    ctx: FedifyContext,
): Promise<{ updateActivity: Update; fedifyObject: FedifyNote | Article }> {
    const { fedifyObject, ccs } = await getFedifyObjectForPost(post, ctx);
    const updateActivity = new Update({
        id: ctx.getObjectUri(Update, { id: randomUUID() }),
        actor: post.author.apId,
        object: fedifyObject,
        to: PUBLIC_COLLECTION,
        ccs: ccs,
    });

    return {
        updateActivity,
        fedifyObject,
    };
}

export async function buildAnnounceActivityForPost(
    account: Account,
    post: Post,
    ctx: FedifyContext,
): Promise<Announce> {
    const announceId = ctx.getObjectUri(Announce, {
        id: createHash('sha256').update(post.apId.href).digest('hex'),
    });

    const announce = new Announce({
        id: announceId,
        actor: account.apId,
        object: post.apId,
        to: PUBLIC_COLLECTION,
        cc: account.apFollowers,
    });

    return announce;
}
