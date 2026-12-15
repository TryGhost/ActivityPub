import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Logger } from '@logtape/logtape';

import type { MessageQueueAdapterDependencies } from '@/mq/adapter';
import {
    createRedisAdapter,
    EVENT_MAX_ATTEMPTS,
} from '@/mq/adapters/redis/adapter';

const queues = vi.hoisted(
    () =>
        new Map<
            string,
            {
                enqueue: ReturnType<typeof vi.fn>;
                handler?: (message: unknown) => Promise<void>;
            }
        >(),
);

vi.mock('@fedify/redis', () => ({
    RedisMessageQueue: class {
        enqueue = vi.fn().mockResolvedValue(undefined);
        handler?: (message: unknown) => Promise<void>;

        constructor(_redis: unknown, options: { queueKey: string }) {
            queues.set(options.queueKey, this);
        }

        // Never resolves, like a queue that listens until aborted
        listen(handler: (message: unknown) => Promise<void>) {
            this.handler = handler;

            return new Promise(() => {});
        }
    },
}));

vi.mock('@/helpers/redis', () => ({
    createRedisConnection: vi.fn(),
}));

const EVENTS_QUEUE_KEY = 'activitypub:mq:events:queue';

describe('createRedisAdapter', () => {
    let dependencies: MessageQueueAdapterDependencies;

    beforeEach(() => {
        queues.clear();
        dependencies = {
            logger: {
                warn: vi.fn(),
                error: vi.fn(),
            } as unknown as Logger,
            reportError: vi.fn(),
            recordPermanentDeliveryFailure: vi.fn(),
        };
    });

    afterEach(() => {
        vi.unstubAllEnvs();
    });

    describe('failed events', () => {
        const event = { name: 'test.event', host: 'example.com', data: {} };
        const error = new Error('Handler failed');

        it('should re-enqueue the event with a delay', async () => {
            const adapter = createRedisAdapter(dependencies);
            adapter.listenEvents(vi.fn().mockRejectedValue(error));
            const eventsQueue = queues.get(EVENTS_QUEUE_KEY)!;

            await eventsQueue.handler!({ event, attempt: 2 });

            await vi.waitFor(() =>
                expect(eventsQueue.enqueue).toHaveBeenCalledWith(
                    { event, attempt: 3 },
                    { delay: Temporal.Duration.from({ seconds: 2 }) },
                ),
            );
            expect(dependencies.reportError).toHaveBeenCalledWith(error);
        });

        it('should drop the event after the last attempt', async () => {
            const adapter = createRedisAdapter(dependencies);
            adapter.listenEvents(vi.fn().mockRejectedValue(error));
            const eventsQueue = queues.get(EVENTS_QUEUE_KEY)!;

            await eventsQueue.handler!({ event, attempt: EVENT_MAX_ATTEMPTS });

            await vi.waitFor(() =>
                expect(dependencies.logger.error).toHaveBeenCalledWith(
                    'Dropping event [{event}] for {host} after {attempt} attempts: {error}',
                    {
                        event: 'test.event',
                        host: 'example.com',
                        attempt: EVENT_MAX_ATTEMPTS,
                        error,
                    },
                ),
            );
            expect(eventsQueue.enqueue).not.toHaveBeenCalled();
        });
    });

    it.each(['0', '-1', '2.5', 'many'])(
        'should reject MQ_REDIS_WORKERS=%s',
        (workers) => {
            vi.stubEnv('MQ_REDIS_WORKERS', workers);

            expect(() => createRedisAdapter(dependencies)).toThrow(
                `Invalid MQ_REDIS_WORKERS "${workers}"`,
            );
        },
    );
});
