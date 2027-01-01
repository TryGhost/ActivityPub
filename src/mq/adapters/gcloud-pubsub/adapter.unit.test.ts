import { afterEach, describe, expect, it, vi } from 'vitest';

import type { Logger } from '@logtape/logtape';
import { Hono } from 'hono';

import type { MessageQueueAdapter } from '@/mq/adapter';
import { createGCloudPubSubAdapter } from '@/mq/adapters/gcloud-pubsub/adapter';

const GHOST_PUSH_PATH = '/.ghost/activitypub/pubsub/ghost/push';
const FEDIFY_PUSH_PATH = '/.ghost/activitypub/pubsub/fedify/push';

const logger = {
    error: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
} as unknown as Logger;

function createAdapter() {
    return createGCloudPubSubAdapter({
        logger,
        reportError: vi.fn(),
        recordPermanentDeliveryFailure: vi.fn(),
    });
}

// Mounts the routes the same way the app does, including the request logger
function mount(adapter: MessageQueueAdapter) {
    const app = new Hono<{ Variables: { logger: Logger } }>();

    app.use(async (ctx, next) => {
        ctx.set('logger', logger);
        await next();
    });

    for (const route of adapter.routes) {
        for (const middleware of route.middleware) {
            app.use(route.path, middleware);
        }

        app.post(route.path, route.handler);
    }

    return app;
}

describe('createGCloudPubSubAdapter', () => {
    afterEach(() => {
        vi.unstubAllEnvs();
    });

    it('should reject unauthenticated pushes when push auth is configured', async () => {
        vi.stubEnv('NODE_ENV', 'production');
        vi.stubEnv('PUBSUB_PUSH_AUDIENCE', 'https://ap.example.com');
        vi.stubEnv(
            'PUBSUB_PUSH_SERVICE_ACCOUNT',
            'pusher@project.iam.gserviceaccount.com',
        );

        const adapter = createAdapter();
        const app = mount(adapter);

        expect(adapter.routes.map((route) => route.path)).toEqual([
            GHOST_PUSH_PATH,
            FEDIFY_PUSH_PATH,
        ]);

        for (const path of [GHOST_PUSH_PATH, FEDIFY_PUSH_PATH]) {
            const response = await app.request(path, {
                method: 'POST',
                body: '{}',
            });

            expect(response.status).toBe(401);
        }
    });

    it.each([
        ['neither', {}],
        [
            'only the audience',
            { PUBSUB_PUSH_AUDIENCE: 'https://ap.example.com' },
        ],
        [
            'only the service account',
            {
                PUBSUB_PUSH_SERVICE_ACCOUNT:
                    'pusher@project.iam.gserviceaccount.com',
            },
        ],
    ])(
        'should register no push routes in production when %s of the push auth variables is set',
        (_, env) => {
            vi.stubEnv('NODE_ENV', 'production');
            vi.stubEnv('PUBSUB_PUSH_AUDIENCE', '');
            vi.stubEnv('PUBSUB_PUSH_SERVICE_ACCOUNT', '');

            for (const [key, value] of Object.entries(env)) {
                vi.stubEnv(key, value);
            }

            expect(createAdapter().routes).toEqual([]);
        },
    );

    it('should accept unsigned emulator pushes in local environments', async () => {
        vi.stubEnv('NODE_ENV', 'testing');
        vi.stubEnv('PUBSUB_PUSH_AUDIENCE', '');
        vi.stubEnv('PUBSUB_PUSH_SERVICE_ACCOUNT', '');

        const app = mount(createAdapter());

        // Without auth, the request reaches the handler, which rejects the
        // empty payload
        const response = await app.request(GHOST_PUSH_PATH, {
            method: 'POST',
            body: '{}',
        });

        expect(response.status).toBe(400);
    });
});
