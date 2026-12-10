import { describe, expect, it, vi } from 'vitest';

import { LoginTicket, type TokenPayload } from 'google-auth-library';
import { Hono } from 'hono';

import { createPubSubPushAuthMiddleware } from './pubsub-push-auth';

type VerifyIdToken = NonNullable<
    Parameters<typeof createPubSubPushAuthMiddleware>[1]
>['verifyIdToken'];

type TestApp = Hono<{
    Variables: { logger: { warn: ReturnType<typeof vi.fn> } };
}>;

const config = {
    audience: 'stg-activitypub-pubsub-push',
    serviceAccountEmail:
        'stg-ap-pubsub-push@ghost-activitypub-stg.iam.gserviceaccount.com',
};

function createApp(verifyIdToken: VerifyIdToken) {
    const warn = vi.fn();
    const handler = vi.fn();
    const app: TestApp = new Hono();

    app.use(async (c, next) => {
        c.set('logger', { warn });
        await next();
    });
    app.use(createPubSubPushAuthMiddleware(config, { verifyIdToken }));
    app.post('/push', (c) => {
        handler();
        return c.text('handled');
    });

    return { app, handler, warn };
}

function ticketFor(payload: Partial<TokenPayload>) {
    return new LoginTicket('envelope', {
        iss: 'https://accounts.google.com',
        sub: '1234',
        aud: config.audience,
        iat: 0,
        exp: 0,
        ...payload,
    });
}

async function push(app: TestApp, authorization?: string) {
    return app.request('/push', {
        method: 'POST',
        headers: authorization ? { Authorization: authorization } : {},
    });
}

describe('createPubSubPushAuthMiddleware', () => {
    it('handles a push with a valid token', async () => {
        const verifyIdToken = vi.fn<VerifyIdToken>().mockResolvedValue(
            ticketFor({
                email: config.serviceAccountEmail,
                email_verified: true,
            }),
        );
        const { app, handler, warn } = createApp(verifyIdToken);

        const res = await push(app, 'Bearer valid-token');

        expect(res.status).toBe(200);
        expect(handler).toHaveBeenCalledTimes(1);
        expect(verifyIdToken).toHaveBeenCalledWith({
            idToken: 'valid-token',
            audience: config.audience,
        });
        expect(warn).not.toHaveBeenCalled();
    });

    it('rejects a push without an Authorization header', async () => {
        const verifyIdToken = vi.fn<VerifyIdToken>();
        const { app, handler, warn } = createApp(verifyIdToken);

        const res = await push(app);

        expect(res.status).toBe(401);
        expect(handler).not.toHaveBeenCalled();
        expect(verifyIdToken).not.toHaveBeenCalled();
        expect(warn).toHaveBeenCalledWith(
            'Pub/Sub push failed the token check: {problem}',
            { problem: 'missing bearer token' },
        );
    });

    it('rejects a push with a non-Bearer Authorization header', async () => {
        const verifyIdToken = vi.fn<VerifyIdToken>();
        const { app, handler, warn } = createApp(verifyIdToken);

        const res = await push(app, 'Basic dXNlcjpwYXNz');

        expect(res.status).toBe(401);
        expect(handler).not.toHaveBeenCalled();
        expect(verifyIdToken).not.toHaveBeenCalled();
        expect(warn).toHaveBeenCalledWith(expect.any(String), {
            problem: 'missing bearer token',
        });
    });

    it('rejects a push whose token fails verification', async () => {
        const verifyIdToken = vi
            .fn<VerifyIdToken>()
            .mockRejectedValue(new Error('Wrong recipient'));
        const { app, handler, warn } = createApp(verifyIdToken);

        const res = await push(app, 'Bearer bad-token');

        expect(res.status).toBe(401);
        expect(handler).not.toHaveBeenCalled();
        expect(warn).toHaveBeenCalledWith(expect.any(String), {
            problem: 'invalid token',
        });
    });

    it('rejects a push with a token for another account', async () => {
        const verifyIdToken = vi.fn<VerifyIdToken>().mockResolvedValue(
            ticketFor({
                email: 'someone-else@example.iam.gserviceaccount.com',
                email_verified: true,
            }),
        );
        const { app, handler, warn } = createApp(verifyIdToken);

        const res = await push(app, 'Bearer other-token');

        expect(res.status).toBe(403);
        expect(handler).not.toHaveBeenCalled();
        expect(warn).toHaveBeenCalledWith(expect.any(String), {
            problem:
                'token for another account: someone-else@example.iam.gserviceaccount.com',
        });
    });

    it('rejects a push whose token email is not verified', async () => {
        const verifyIdToken = vi.fn<VerifyIdToken>().mockResolvedValue(
            ticketFor({
                email: config.serviceAccountEmail,
                email_verified: false,
            }),
        );
        const { app, handler, warn } = createApp(verifyIdToken);

        const res = await push(app, 'Bearer unverified-token');

        expect(res.status).toBe(403);
        expect(handler).not.toHaveBeenCalled();
        expect(warn).toHaveBeenCalledWith(expect.any(String), {
            problem: 'token email not verified',
        });
    });

    it('rejects a push whose token has no email', async () => {
        const verifyIdToken = vi
            .fn<VerifyIdToken>()
            .mockResolvedValue(ticketFor({}));
        const { app, handler, warn } = createApp(verifyIdToken);

        const res = await push(app, 'Bearer no-email-token');

        expect(res.status).toBe(403);
        expect(handler).not.toHaveBeenCalled();
        expect(warn).toHaveBeenCalledWith(expect.any(String), {
            problem: 'token for another account: no email',
        });
    });

    it('never logs the token itself', async () => {
        const verifyIdToken = vi
            .fn<VerifyIdToken>()
            .mockRejectedValue(
                new Error('Invalid token signature: secret-token-value'),
            );
        const { app, warn } = createApp(verifyIdToken);

        await push(app, 'Bearer secret-token-value');

        expect(JSON.stringify(warn.mock.calls)).not.toContain(
            'secret-token-value',
        );
    });
});
