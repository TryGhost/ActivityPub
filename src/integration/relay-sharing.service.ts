import type { Account } from '@/account/account.entity';
import type { KnexRelaySharingRepository } from '@/integration/relay-sharing.repository.knex';
import { isPublicPost, type Post } from '@/post/post.entity';

export type RelayActivityType = 'create' | 'update' | 'delete';

/**
 * Lets sites send their public posts, but not replies, to the relays
 * configured for the server (`RELAY_INBOXES`). Sites turn this on themselves
 * and it's off by default.
 *
 * - A post is sent to the relays when it's created while relay sharing is on,
 *   and is then recorded as shared
 * - Updates of a shared post are only sent while relay sharing is on
 * - The deletion of a shared post is always sent, so a post deleted after
 *   turning relay sharing off doesn't stay on the relays
 *
 * Like Bluesky sharing, the setting is kept when a site turns ActivityPub off,
 * so it applies again when the site turns it back on and gets its account
 * back.
 */
export class RelaySharingService {
    constructor(
        private readonly relaySharingRepository: KnexRelaySharingRepository,
        private readonly relayInboxes: URL[],
    ) {}

    hasRelays(): boolean {
        return this.relayInboxes.length > 0;
    }

    async enableForAccount(account: Account): Promise<void> {
        await this.relaySharingRepository.enable(account.id);
    }

    async disableForAccount(account: Account): Promise<void> {
        await this.relaySharingRepository.disable(account.id);
    }

    /**
     * Get the relay inboxes an activity about a post should be sent to, which
     * is none if the post isn't shared with the relays
     */
    async getRelayInboxes(
        post: Post,
        activityType: RelayActivityType,
    ): Promise<URL[]> {
        if (
            !this.hasRelays() ||
            post.id === null ||
            !isPublicPost(post) ||
            post.inReplyTo !== null
        ) {
            return [];
        }

        let shouldSend: boolean;

        switch (activityType) {
            case 'create':
                shouldSend = await this.relaySharingRepository.isEnabled(
                    post.author.id,
                );
                break;
            case 'update':
                shouldSend =
                    (await this.relaySharingRepository.isEnabled(
                        post.author.id,
                    )) &&
                    (await this.relaySharingRepository.isPostShared(post.id));
                break;
            case 'delete':
                shouldSend = await this.relaySharingRepository.isPostShared(
                    post.id,
                );
                break;
            default: {
                const exhaustiveCheck: never = activityType;
                throw new Error(`Unknown activity type: ${exhaustiveCheck}`);
            }
        }

        return shouldSend ? this.relayInboxes : [];
    }

    /**
     * Record that a post has been sent to the relays, so its deletion is sent
     * to them too
     */
    async markPostShared(post: Post): Promise<void> {
        if (post.id === null) {
            return;
        }

        await this.relaySharingRepository.addSharedPost(post.id);
    }
}
