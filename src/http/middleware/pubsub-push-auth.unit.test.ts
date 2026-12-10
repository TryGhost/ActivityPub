import { describe, expect, it, vi } from 'vitest';

import { LoginTicket, type TokenPayload } from 'google-auth-library';
import { Hono } from 'hono';

import { createPubSubPushAuthMiddleware } from './pubsub-push-auth';

type VerifyIdToken = NonNullable<
    Parameters<typeof createPubSubPushAuthMiddleware>[1]
>['verifyIdToken'];

const config = {
    audience: 'stg-activitypub-pubsub-push',
    serviceAccountEmail:
        'stg-ap-pubsub-push@ghost-activitypub-stg.iam.gserviceaccount.com',
};

type TestApp = Hono<{
    Variables: {
        logger: {
            info: ReturnType<typeof vi.fn>;
            warn: ReturnType<typeof vi.fn>;
        };
    };
}>;

function createApp(verifyIdToken: VerifyIdToken) {
    const info = vi.fn();
    const warn = vi.fn();
    const app: TestApp = new Hono();

    app.use(async (c, next) => {
        c.set('logger', { info, warn });
        await next();
    });
    app.use(createPubSubPushAuthMiddleware(config, { verifyIdToken }));
    app.post('/push', (c) => c.text('handled'));

    return { app, info, warn };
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
    it('logs the first push that passes the check, and only the first', async () => {
        const verifyIdToken = vi.fn<VerifyIdToken>().mockResolvedValue(
            ticketFor({
                email: config.serviceAccountEmail,
                email_verified: true,
            }),
        );
        const { app, info } = createApp(verifyIdToken);

        await push(app, 'Bearer first-token');
        await push(app, 'Bearer second-token');

        expect(info).toHaveBeenCalledTimes(1);
        expect(info).toHaveBeenCalledWith(
            'Pub/Sub push passed the token check',
        );
    });

    it('handles a push with a valid token without a warning', async () => {
        const verifyIdToken = vi.fn<VerifyIdToken>().mockResolvedValue(
            ticketFor({
                email: config.serviceAccountEmail,
                email_verified: true,
            }),
        );
        const { app, warn } = createApp(verifyIdToken);

        const res = await push(app, 'Bearer valid-token');

        expect(res.status).toBe(200);
        expect(await res.text()).toBe('handled');
        expect(verifyIdToken).toHaveBeenCalledWith({
            idToken: 'valid-token',
            audience: config.audience,
        });
        expect(warn).not.toHaveBeenCalled();
    });

    it('logs and still handles a push without an Authorization header', async () => {
        const verifyIdToken = vi.fn<VerifyIdToken>();
        const { app, warn } = createApp(verifyIdToken);

        const res = await push(app);

        expect(res.status).toBe(200);
        expect(verifyIdToken).not.toHaveBeenCalled();
        expect(warn).toHaveBeenCalledWith(
            'Pub/Sub push failed the token check: {problem}',
            { problem: 'missing bearer token' },
        );
    });

    it('logs and still handles a push with a non-Bearer Authorization header', async () => {
        const verifyIdToken = vi.fn<VerifyIdToken>();
        const { app, warn } = createApp(verifyIdToken);

        const res = await push(app, 'Basic dXNlcjpwYXNz');

        expect(res.status).toBe(200);
        expect(verifyIdToken).not.toHaveBeenCalled();
        expect(warn).toHaveBeenCalledWith(expect.any(String), {
            problem: 'missing bearer token',
        });
    });

    it('logs and still handles a push whose token fails verification', async () => {
        const verifyIdToken = vi
            .fn<VerifyIdToken>()
            .mockRejectedValue(new Error('Wrong recipient'));
        const { app, warn } = createApp(verifyIdToken);

        const res = await push(app, 'Bearer bad-token');

        expect(res.status).toBe(200);
        expect(warn).toHaveBeenCalledWith(expect.any(String), {
            problem: 'invalid token',
        });
    });

    it('logs and still handles a push with a token for another account', async () => {
        const verifyIdToken = vi.fn<VerifyIdToken>().mockResolvedValue(
            ticketFor({
                email: 'someone-else@example.iam.gserviceaccount.com',
                email_verified: true,
            }),
        );
        const { app, warn } = createApp(verifyIdToken);

        const res = await push(app, 'Bearer other-token');

        expect(res.status).toBe(200);
        expect(warn).toHaveBeenCalledWith(expect.any(String), {
            problem:
                'token for another account: someone-else@example.iam.gserviceaccount.com',
        });
    });

    it('logs and still handles a push whose token email is not verified', async () => {
        const verifyIdToken = vi.fn<VerifyIdToken>().mockResolvedValue(
            ticketFor({
                email: config.serviceAccountEmail,
                email_verified: false,
            }),
        );
        const { app, warn } = createApp(verifyIdToken);

        const res = await push(app, 'Bearer unverified-token');

        expect(res.status).toBe(200);
        expect(warn).toHaveBeenCalledWith(expect.any(String), {
            problem: 'token email not verified',
        });
    });

    it('logs and still handles a push whose token has no email', async () => {
        const verifyIdToken = vi
            .fn<VerifyIdToken>()
            .mockResolvedValue(ticketFor({}));
        const { app, warn } = createApp(verifyIdToken);

        const res = await push(app, 'Bearer no-email-token');

        expect(res.status).toBe(200);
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
