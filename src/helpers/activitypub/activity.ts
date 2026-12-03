import { createHash, randomUUID } from 'node:crypto';

import {
    type Activity,
    type Actor,
    Announce,
    Article,
    Create,
    Note as FedifyNote,
    Image,
    Mention,
    PUBLIC_COLLECTION,
    Update,
} from '@fedify/vocab';

import type { Account } from '@/account/account.entity';
import { getAccountHandleHost } from '@/account/utils';
import type { FedifyContext } from '@/app';
import { ACTOR_DEFAULT_HANDLE } from '@/constants';
import { type Post, PostType } from '@/post/post.entity';

// Fedify authenticates the activity's actor ID, not the identity returned by
// dereferencing that ID later in an inbox handler.
export async function getInboxActor(
    ctx: FedifyContext,
    activity: Activity,
): Promise<Actor | null> {
    const actorId = activity.actorId;
    if (!actorId) {
        return null;
    }

    const actor = await activity.getActor(ctx);
    if (actor?.id?.href !== actorId.href) {
        return null;
    }

    return actor;
}

async function getFedifyObjectForPost(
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

export function ignoreOwnActivities<A extends Activity, R>(
    fn: (ctx: FedifyContext, activity: A) => Promise<R>,
) {
    return async (ctx: FedifyContext, activity: A): Promise<R | undefined> => {
        const ownActorId = ctx.getActorUri(ACTOR_DEFAULT_HANDLE);
        const sentByRecipient = activity.actorIds.some(
            (actorId) => actorId.href === ownActorId.href,
        );

        if (sentByRecipient) {
            ctx.data.logger.info(
                'Ignoring inbox activity {activityId} as its actor is the receiving account',
                { activityId: activity.id?.href },
            );
            return;
        }

        return fn(ctx, activity);
    };
}
