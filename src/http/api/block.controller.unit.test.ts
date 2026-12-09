import { beforeEach, describe, expect, it, vi } from 'vitest';

import { Hono } from 'hono';

import type { Account } from '@/account/account.entity';
import type { AccountService } from '@/account/account.service';
import type { HonoContextVariables } from '@/app';
import { ok } from '@/core/result';
import { BlockController } from '@/http/api/block.controller';
import type { BlocksView } from '@/http/api/views/blocks.view';

describe('BlockController', () => {
    let account: Account;
    let accountService: AccountService;
    let app: Hono<{ Variables: HonoContextVariables }>;

    beforeEach(() => {
        account = { id: 123 } as unknown as Account;
        accountService = {
            blockAccountByApId: vi.fn().mockResolvedValue(ok(true)),
            unblockAccountByApId: vi.fn().mockResolvedValue(ok(true)),
            blockDomain: vi.fn().mockResolvedValue(ok(true)),
            unblockDomain: vi.fn().mockResolvedValue(ok(true)),
        } as unknown as AccountService;

        const controller = new BlockController(
            accountService,
            {} as BlocksView,
        );

        // Route the requests through Hono so that the route parameters are
        // decoded the same way as they are in the app
        app = new Hono<{ Variables: HonoContextVariables }>();
        app.use('*', async (ctx, next) => {
            ctx.set('account', account);
            await next();
        });
        app.post('/actions/block/:id', (ctx) => controller.handleBlock(ctx));
        app.post('/actions/unblock/:id', (ctx) =>
            controller.handleUnblock(ctx),
        );
        app.post('/actions/block/domain/:domain', (ctx) =>
            controller.handleBlockDomain(ctx),
        );
        app.post('/actions/unblock/domain/:domain', (ctx) =>
            controller.handleUnblockDomain(ctx),
        );
    });

    describe.each([
        {
            route: 'actions/block',
            method: 'blockAccountByApId' as const,
            status: 201,
        },
        {
            route: 'actions/unblock',
            method: 'unblockAccountByApId' as const,
            status: 200,
        },
        {
            route: 'actions/block/domain',
            method: 'blockDomain' as const,
            status: 201,
        },
        {
            route: 'actions/unblock/domain',
            method: 'unblockDomain' as const,
            status: 200,
        },
    ])('POST $route', ({ route, method, status }) => {
        async function request(id: string) {
            return app.request(`/${route}/${encodeURIComponent(id)}`, {
                method: 'POST',
            });
        }

        it('should use the URL provided in the route', async () => {
            const id = 'https://example.com/users/alice';

            const response = await request(id);

            expect(response.status).toBe(status);
            expect(accountService[method]).toHaveBeenCalledWith(
                account,
                new URL(id),
            );
        });

        it('should not decode percent-encoded characters in the URL', async () => {
            const id = 'https://example.com/users/%40alice';

            const response = await request(id);

            expect(response.status).toBe(status);
            expect(accountService[method]).toHaveBeenCalledTimes(1);
            expect(
                vi.mocked(accountService[method]).mock.calls[0][1].href,
            ).toBe(id);
        });

        it('should accept a URL containing an invalid escape sequence', async () => {
            const id = 'https://example.com/users/alice%zz';

            const response = await request(id);

            expect(response.status).toBe(status);
            expect(accountService[method]).toHaveBeenCalledTimes(1);
            expect(
                vi.mocked(accountService[method]).mock.calls[0][1].href,
            ).toBe(id);
        });

        it('should return a 400 when the route does not contain a URL', async () => {
            const response = await request('not-a-url');

            expect(response.status).toBe(400);
            expect(accountService[method]).not.toHaveBeenCalled();
        });
    });
});
