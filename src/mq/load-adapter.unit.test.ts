import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import type { Logger } from '@logtape/logtape';

import type { MessageQueueAdapterDependencies } from '@/mq/adapter';
import { loadMessageQueueAdapter } from '@/mq/load-adapter';

const completeAdapter = `{
    queue: { enqueue: async () => {}, listen: async () => {} },
    publishEvent: async () => {},
    listenEvents: () => {},
    routes: [],
}`;

describe('loadMessageQueueAdapter', () => {
    const dependencies = {
        logger: {} as Logger,
        reportError: vi.fn(),
        recordPermanentDeliveryFailure: vi.fn(),
    } satisfies MessageQueueAdapterDependencies;

    let dir: string;

    async function writeModule(name: string, source: string) {
        const file = path.join(dir, name);

        await writeFile(file, source);

        return file;
    }

    beforeAll(async () => {
        dir = await mkdtemp(path.join(tmpdir(), 'mq-adapter-'));
    });

    afterAll(async () => {
        await rm(dir, { recursive: true, force: true });
    });

    it('should reject an unknown adapter name', async () => {
        await expect(
            loadMessageQueueAdapter('rabbitmq', dependencies),
        ).rejects.toThrow(
            'Unknown message queue adapter [rabbitmq]. Built-in adapters: gcloud-pubsub, redis.',
        );
    });

    it('should load a custom adapter from a path and pass it the dependencies', async () => {
        const file = await writeModule(
            'custom.mjs',
            `export default async (dependencies) => ({
                ...${completeAdapter},
                dependencies,
            });`,
        );

        const result = await loadMessageQueueAdapter(file, dependencies);

        expect(Array.isArray(result.routes)).toBe(true);
        expect(result).toHaveProperty('dependencies', dependencies);
    });

    it('should reject a module without a default factory function', async () => {
        const file = await writeModule(
            'no-default.mjs',
            `export const adapter = ${completeAdapter};`,
        );

        await expect(
            loadMessageQueueAdapter(file, dependencies),
        ).rejects.toThrow(
            `Message queue adapter [${file}] must have a factory function as its default export`,
        );
    });

    it('should name every member an adapter is missing', async () => {
        const file = await writeModule(
            'incomplete.mjs',
            `export default () => ({
                queue: { enqueue: async () => {} },
                publishEvent: async () => {},
            });`,
        );

        await expect(
            loadMessageQueueAdapter(file, dependencies),
        ).rejects.toThrow(
            `Message queue adapter [${file}] is missing or has invalid: queue.listen(), listenEvents(), routes`,
        );
    });

    it('should name every invalid route member', async () => {
        const file = await writeModule(
            'invalid-routes.mjs',
            `export default () => ({
                ...${completeAdapter},
                routes: [
                    { path: '/push', middleware: [], handler: () => {} },
                    { path: '/other', middleware: ['auth'] },
                ],
            });`,
        );

        await expect(
            loadMessageQueueAdapter(file, dependencies),
        ).rejects.toThrow(
            `Message queue adapter [${file}] is missing or has invalid: routes[1].middleware, routes[1].handler`,
        );
    });

    it('should name empty slots in the routes as invalid', async () => {
        const file = await writeModule(
            'sparse-routes.mjs',
            `const middleware = [];
            middleware.length = 1;
            const routes = [{ path: '/push', middleware, handler: () => {} }];
            routes.length = 2;
            export default () => ({ ...${completeAdapter}, routes });`,
        );

        await expect(
            loadMessageQueueAdapter(file, dependencies),
        ).rejects.toThrow(
            `Message queue adapter [${file}] is missing or has invalid: routes[0].middleware, routes[1].path, routes[1].middleware, routes[1].handler`,
        );
    });
});
