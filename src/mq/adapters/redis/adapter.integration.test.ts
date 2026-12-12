import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import type { Logger } from '@logtape/logtape';
import type { Cluster, Redis } from 'ioredis';

import { createRedisConnection } from '@/helpers/redis';
import type {
    MessageQueueAdapter,
    MessageQueueAdapterDependencies,
    QueuedEvent,
} from '@/mq/adapter';
import { createRedisAdapter } from '@/mq/adapters/redis/adapter';

function received<T>(): {
    promise: Promise<T>;
    resolve: (value: T) => void;
} {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((r) => {
        resolve = r;
    });

    return { promise, resolve };
}

describe('createRedisAdapter', () => {
    const logger = {
        debug: vi.fn(),
        info: vi.fn(),
        warn: vi.fn(),
        error: vi.fn(),
    } as unknown as Logger;
    const dependencies = {
        logger,
        reportError: vi.fn(),
        recordPermanentDeliveryFailure: vi.fn(),
    } satisfies MessageQueueAdapterDependencies;
    const stopListening = new AbortController();

    let redis: Redis | Cluster;
    let adapter: MessageQueueAdapter;
    // A queue only listens once, so tests swap the handlers
    let onTask: (message: unknown) => Promise<void>;
    let onEvent: (event: QueuedEvent) => Promise<void>;

    beforeAll(async () => {
        redis = createRedisConnection(logger);

        for (const queue of ['fedify', 'events']) {
            for (const key of ['channel', 'queue', 'lock']) {
                await redis.del(`activitypub:mq:${queue}:${key}`);
            }
        }

        adapter = createRedisAdapter(dependencies);

        void adapter.queue.listen((message) => onTask(message), {
            signal: stopListening.signal,
        });
        adapter.listenEvents((event) => onEvent(event));
    });

    afterAll(() => {
        stopListening.abort();
        redis.disconnect();
    });

    it('should deliver federation tasks to the listener', async () => {
        const task = received<unknown>();
        onTask = async (message) => task.resolve(message);

        await adapter.queue.enqueue({ id: 'task-1', type: 'outbox' });

        await expect(task.promise).resolves.toEqual({
            id: 'task-1',
            type: 'outbox',
        });
    });

    it('should keep processing federation tasks after one fails', async () => {
        const error = new Error('Task failed');
        const task = received<unknown>();
        onTask = async (message) => {
            if (
                typeof message === 'object' &&
                message !== null &&
                'id' in message &&
                message.id === 'failing'
            ) {
                throw error;
            }

            task.resolve(message);
        };

        await adapter.queue.enqueue({ id: 'failing' });
        await adapter.queue.enqueue({ id: 'next' });

        await expect(task.promise).resolves.toEqual({ id: 'next' });
        expect(dependencies.reportError).toHaveBeenCalledWith(error);
    });

    it('should deliver events to the listener', async () => {
        const event = received<QueuedEvent>();
        onEvent = async (incoming) => event.resolve(incoming);

        await adapter.publishEvent({
            name: 'test.event',
            host: 'example.com',
            data: { id: 123 },
        });

        await expect(event.promise).resolves.toEqual({
            name: 'test.event',
            host: 'example.com',
            data: { id: 123 },
        });
    });

    it('should retry an event whose handler fails', async () => {
        const retried = received<QueuedEvent>();
        const attempts: number[] = [];
        onEvent = async (incoming) => {
            attempts.push(Date.now());

            if (attempts.length === 1) {
                throw new Error('Handler failed');
            }

            retried.resolve(incoming);
        };

        await adapter.publishEvent({
            name: 'test.event',
            host: 'example.com',
            data: { id: 456 },
        });

        await expect(retried.promise).resolves.toEqual({
            name: 'test.event',
            host: 'example.com',
            data: { id: 456 },
        });
        expect(attempts).toHaveLength(2);
        expect(attempts[1] - attempts[0]).toBeGreaterThanOrEqual(1000);
    });
});
