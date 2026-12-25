import { isPublicPost, type Post } from '@/post/post.entity';

/**
 * Sends public posts, but not replies, to the relays configured for the
 * server (`RELAY_INBOXES`), which pass them on to the servers that subscribe
 * to them. Covers the creation, update and deletion of those posts. Without
 * configured relays, nothing is sent.
 */
export class RelaySharingService {
    constructor(private readonly relayInboxes: URL[]) {}

    hasRelays(): boolean {
        return this.relayInboxes.length > 0;
    }

    /**
     * Get the relay inboxes an activity about a post should be sent to, which
     * is none if the post isn't shared with the relays
     */
    getRelayInboxes(post: Post): URL[] {
        if (!isPublicPost(post) || post.inReplyTo !== null) {
            return [];
        }

        return this.relayInboxes;
    }
}
