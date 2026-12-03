import { describe, expect, it } from 'vitest';

import { PostQuotedEvent } from '@/post/post-quoted.event';

describe('PostQuotedEvent', () => {
    it('should survive a round trip through JSON', () => {
        const restored = PostQuotedEvent.fromJSON(
            new PostQuotedEvent(123).toJSON(),
        );

        expect(restored.getPostId()).toBe(123);
    });

    it('should throw an error if postId is not a number', () => {
        expect(() => PostQuotedEvent.fromJSON({ postId: '123' })).toThrow(
            'postId must be a number',
        );
    });
});
