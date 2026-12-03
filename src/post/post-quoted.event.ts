import type { SerializableEvent } from '@/events/event';

/**
 * A post's quote was approved by the quoted author, either when the post
 * arrived or in a later update
 */
export class PostQuotedEvent implements SerializableEvent {
    constructor(private readonly postId: number) {}

    static getName(): string {
        return 'post.quoted';
    }

    getName(): string {
        return PostQuotedEvent.getName();
    }

    getPostId(): number {
        return this.postId;
    }

    toJSON(): Record<string, unknown> {
        return {
            postId: this.postId,
        };
    }

    static fromJSON(data: Record<string, unknown>): PostQuotedEvent {
        if (typeof data.postId !== 'number') {
            throw new Error('postId must be a number');
        }
        return new PostQuotedEvent(data.postId);
    }
}
