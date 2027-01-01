import {
    type MessageQueue,
    type MessageQueueEnqueueOptions,
    type MessageQueueListenOptions,
    ParallelMessageQueue,
} from '@fedify/fedify';
import { RedisMessageQueue } from '@fedify/redis';

import { createRedisConnection } from '@/helpers/redis';
import type {
    MessageQueueAdapter,
    MessageQueueAdapterDependencies,
    QueuedEvent,
} from '@/mq/adapter';

const DEFAULT_WORKERS = 10;

/**
 * Attempts per event before it is dropped. Retries wait 1, 2, 4 and 8
 * seconds
 */
export const EVENT_MAX_ATTEMPTS = 5;

interface EventMessage {
    event: QueuedEvent;
    attempt: number;
}

/**
 * Message queue adapter for Redis, using the `REDIS_*` connection settings
 *
 * Fedify retries failed federation tasks (`nativeRetrial` is false), so its
 * circuit breaker stays on. Both queues remove a message before handling it:
 * a process that dies mid-message loses that message
 */
export function createRedisAdapter(
    dependencies: MessageQueueAdapterDependencies,
): MessageQueueAdapter {
    const workers = getWorkers();
    const createConnection = () => createRedisConnection(dependencies.logger);

    const federationQueue = new ParallelMessageQueue(
        new RedisMessageQueue(createConnection, getKeys('fedify')),
        workers,
    );
    const eventsQueue = new ParallelMessageQueue(
        new RedisMessageQueue(createConnection, getKeys('events')),
        workers,
    );

    return {
        queue: new ErrorReportingQueue(federationQueue, dependencies),
        publishEvent: (event) =>
            eventsQueue.enqueue({ event, attempt: 1 } satisfies EventMessage),
        listenEvents: (handler) => {
            eventsQueue
                .listen(async (message: EventMessage) => {
                    try {
                        await handler(message.event);
                    } catch (error) {
                        await retryEvent(
                            eventsQueue,
                            message,
                            error as Error,
                            dependencies,
                        );
                    }
                })
                .catch((error) => {
                    dependencies.reportError(error);
                    dependencies.logger.error(
                        'Stopped listening for events: {error}',
                        { error },
                    );
                });
        },
        routes: [],
    };
}

/**
 * Keeps one failing task from stopping the queue: `RedisMessageQueue` and
 * `ParallelMessageQueue` stop polling when a handler throws. Fedify has
 * already retried or given up on the task by then
 */
class ErrorReportingQueue implements MessageQueue {
    readonly nativeRetrial = false;

    constructor(
        private readonly queue: MessageQueue,
        private readonly dependencies: MessageQueueAdapterDependencies,
    ) {}

    enqueue(
        message: unknown,
        options?: MessageQueueEnqueueOptions,
    ): Promise<void> {
        return this.queue.enqueue(message, options);
    }

    listen(
        handler: (message: unknown) => Promise<void> | void,
        options?: MessageQueueListenOptions,
    ): Promise<void> {
        return this.queue.listen(async (message: unknown) => {
            try {
                await handler(message);
            } catch (error) {
                this.dependencies.reportError(error as Error);
                this.dependencies.logger.error(
                    'Failed to process federation task: {error}',
                    { error },
                );
            }
        }, options);
    }
}

async function retryEvent(
    eventsQueue: MessageQueue,
    message: EventMessage,
    error: Error,
    dependencies: MessageQueueAdapterDependencies,
) {
    const { event, attempt } = message;

    dependencies.reportError(error);

    if (attempt >= EVENT_MAX_ATTEMPTS) {
        dependencies.logger.error(
            'Dropping event [{event}] for {host} after {attempt} attempts: {error}',
            { event: event.name, host: event.host, attempt, error },
        );

        return;
    }

    dependencies.logger.warn(
        'Retrying event [{event}] for {host} after attempt {attempt}: {error}',
        { event: event.name, host: event.host, attempt, error },
    );

    try {
        await eventsQueue.enqueue(
            { event, attempt: attempt + 1 } satisfies EventMessage,
            { delay: Temporal.Duration.from({ seconds: 2 ** (attempt - 1) }) },
        );
    } catch (enqueueError) {
        dependencies.reportError(enqueueError as Error);
        dependencies.logger.error(
            'Failed to retry event [{event}] for {host}: {error}',
            { event: event.name, host: event.host, error: enqueueError },
        );
    }
}

function getKeys(queue: 'fedify' | 'events') {
    return {
        channelKey: `activitypub:mq:${queue}:channel`,
        queueKey: `activitypub:mq:${queue}:queue`,
        lockKey: `activitypub:mq:${queue}:lock`,
    };
}

function getWorkers(): number {
    const raw = process.env.MQ_REDIS_WORKERS;

    if (!raw) {
        return DEFAULT_WORKERS;
    }

    const workers = Number(raw);

    if (!Number.isInteger(workers) || workers < 1) {
        throw new Error(
            `Invalid MQ_REDIS_WORKERS "${raw}". Expected a whole number of 1 or more.`,
        );
    }

    return workers;
}
