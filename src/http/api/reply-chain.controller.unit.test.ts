import { describe, expect, it, vi } from 'vitest';

import type { AppContext } from '@/app';
import { ok } from '@/core/result';
import { ReplyChainController } from '@/http/api/reply-chain.controller';
import type { ReplyChainView } from '@/http/api/views/reply.chain.view';

function createContext(query: Record<string, string>) {
    return {
        get: vi.fn((key: string) => (key === 'account' ? { id: 1 } : null)),
        req: {
            param: vi.fn(() => 'https://example.com/post/1'),
            query: vi.fn((name: string) => query[name]),
        },
    } as unknown as AppContext;
}

describe('ReplyChainController', () => {
    it.each([
        ['without a format', {}, false],
        ['with the reader format', { format: 'reader' }, true],
        ['with another format', { format: 'other' }, false],
    ])('requests the reply chain %s', async (_, query, forReader) => {
        const replyChainView = {
            getReplyChain: vi.fn().mockResolvedValue(ok({})),
        } as unknown as ReplyChainView;

        const response = await new ReplyChainController(
            replyChainView,
        ).handleGetReplies(createContext({ next: 'cursor', ...query }));

        expect(response.status).toBe(200);
        expect(replyChainView.getReplyChain).toHaveBeenCalledWith(
            1,
            new URL('https://example.com/post/1'),
            'cursor',
            forReader,
        );
    });
});
