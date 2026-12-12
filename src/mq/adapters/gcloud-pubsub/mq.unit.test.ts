import { beforeEach, describe, expect, it, type Mock, vi } from 'vitest';

import type { PubSub, Topic } from '@google-cloud/pubsub';
import type { Logger } from '@logtape/logtape';
import type { Context } from 'hono';

import type { MessageQueueAdapterDependencies } from '@/mq/adapter';
import {
    createPushMessageHandler,
    GCloudPubSubPushMessageQueue,
} from '@/mq/adapters/gcloud-pubsub/mq';

vi.mock('@google-cloud/pubsub', () => ({
    PubSub: vi.fn(),
}));

vi.mock('@opentelemetry/api', () => ({
    context: {
        active: vi.fn(() => ({})),
    },
    propagation: {
        inject: vi.fn(),
    },
}));

vi.mock('@sentry/node', () => ({
    startSpan: vi.fn((_options, callback) => callback()),
    continueTrace: vi.fn((_sentryTrace, callback) => callback()),
}));

describe('GCloudPubSubPushMessageQueue', () => {
    const PROJECT_ID = 'test_project';
    const TOPIC = 'test_topic';

    let mockLogger: Logger;
    let mockTopic: Topic;
    let mockPubSubClient: PubSub;
    let mockDependencies: MessageQueueAdapterDependencies;

    beforeEach(() => {
        mockLogger = {
            info: vi.fn(),
            error: vi.fn(),
            warn: vi.fn(),
            debug: vi.fn(),
        } as unknown as Logger;

        mockTopic = {
            publishMessage: vi.fn(),
        } as unknown as Topic;

        mockPubSubClient = {
            projectId: PROJECT_ID,
            topic: vi.fn((topic) => {
                if (topic === TOPIC) {
                    return mockTopic;
                }

                throw new Error(`Unexpected topic: ${topic}`);
            }),
        } as unknown as PubSub;

        mockDependencies = {
            reportError: vi.fn(),
            recordPermanentDeliveryFailure: vi.fn(),
        } as unknown as MessageQueueAdapterDependencies;
    });

    describe('enqueue', () => {
        it('should publish a message', async () => {
            const mq = new GCloudPubSubPushMessageQueue(
                mockLogger,
                mockPubSubClient,
                mockDependencies,
                TOPIC,
            );

            const message = {
                id: 'abc123',
            };

            await mq.enqueue(message);

            expect(mockTopic.publishMessage).toHaveBeenCalledTimes(1);
            expect(mockTopic.publishMessage).toHaveBeenCalledWith({
                json: expect.objectContaining({
                    ...message,
                    traceContext: expect.any(Object),
                }),
                attributes: {
                    fedifyId: message.id,
                },
            });
        });

        it('should not log sensitive message data', async () => {
            const mq = new GCloudPubSubPushMessageQueue(
                mockLogger,
                mockPubSubClient,
                mockDependencies,
                TOPIC,
            );

            const keys = [
                {
                    keyId: 'https://alice.test/.ghost/activitypub/users/index#main-key',
                    privateKey: { kty: 'RSA', d: 'secret' },
                },
            ];
            const message = {
                id: 'abc123',
                keys,
            };

            await mq.enqueue(message);

            expect(mockTopic.publishMessage).toHaveBeenCalledWith(
                expect.objectContaining({
                    json: expect.objectContaining({ keys }),
                }),
            );

            const [, properties] = (mockLogger.info as Mock).mock.calls[0];

            expect(properties.mq_message.id).toBe(message.id);
            expect(properties.mq_message).not.toHaveProperty('keys');
        });

        it('should handle an error if message publishing fails', async () => {
            const error = new Error('Failed to publish message');

            (mockTopic.publishMessage as Mock).mockRejectedValue(error);

            const mq = new GCloudPubSubPushMessageQueue(
                mockLogger,
                mockPubSubClient,
                mockDependencies,
                TOPIC,
            );

            const message = {
                id: 'abc123',
            };

            await mq.enqueue(message);

            expect(mockDependencies.reportError).toHaveBeenCalledTimes(1);
            expect(mockDependencies.reportError).toHaveBeenCalledWith(error);
        });
    });

    describe('listen', () => {
        it('should return a promise that resolves when the signal is aborted', async () => {
            const mq = new GCloudPubSubPushMessageQueue(
                mockLogger,
                mockPubSubClient,
                mockDependencies,
                TOPIC,
            );

            const abortController = new AbortController();

            const promise = mq.listen(vi.fn(), {
                signal: abortController.signal,
            });

            abortController.abort();

            await expect(promise).resolves.toBeUndefined();
        });

        it('should set that the message queue is listening', async () => {
            const mq = new GCloudPubSubPushMessageQueue(
                mockLogger,
                mockPubSubClient,
                mockDependencies,
                TOPIC,
            );

            expect(mq.isListening).toBe(false);

            const abortController = new AbortController();

            const promise = mq.listen(vi.fn(), {
                signal: abortController.signal,
            });

            expect(mq.isListening).toBe(true);

            abortController.abort();

            await promise;

            expect(mq.isListening).toBe(false);
        });
    });

    describe('handleMessage', () => {
        it('should return a promise that resolves when the message is handled', async () => {
            const mq = new GCloudPubSubPushMessageQueue(
                mockLogger,
                mockPubSubClient,
                mockDependencies,
                TOPIC,
            );

            const handler = vi.fn();

            mq.listen(handler);

            const messageData = {
                id: 'abc123',
            };

            await mq.handleMessage({
                id: 'abc123',
                data: messageData,
                attributes: {
                    fedifyId: 'abc123',
                },
            });

            expect(handler).toHaveBeenCalledTimes(1);
            expect(handler).toHaveBeenCalledWith(messageData);
        });

        it('should return a promise that rejects if the handler throws an error', async () => {
            const mq = new GCloudPubSubPushMessageQueue(
                mockLogger,
                mockPubSubClient,
                mockDependencies,
                TOPIC,
            );

            const error = new Error('Failed to handle message');

            const handler = vi.fn().mockRejectedValue(error);

            mq.listen(handler);

            await expect(
                mq.handleMessage({
                    id: 'abc123',
                    data: {
                        id: 'abc123',
                    },
                    attributes: {
                        fedifyId: 'abc123',
                    },
                }),
            ).rejects.toThrow(error);
        });

        it('should return a promise that rejects if the message queue is not listening', async () => {
            const mq = new GCloudPubSubPushMessageQueue(
                mockLogger,
                mockPubSubClient,
                mockDependencies,
                TOPIC,
            );

            await expect(
                mq.handleMessage({
                    id: 'abc123',
                    data: {
                        id: 'abc123',
                    },
                    attributes: {
                        fedifyId: 'abc123',
                    },
                }),
            ).rejects.toThrow(
                'Message queue is not listening, cannot handle message',
            );
        });

        it('should report the error if an error occurs', async () => {
            const mq = new GCloudPubSubPushMessageQueue(
                mockLogger,
                mockPubSubClient,
                mockDependencies,
                TOPIC,
            );

            const error = new Error('Failed to handle message');
            const handler = vi.fn().mockRejectedValue(error);
            mq.listen(handler);

            await expect(
                mq.handleMessage({
                    id: 'abc123',
                    data: {
                        id: 'abc123',
                    },
                    attributes: {
                        fedifyId: 'abc123',
                    },
                }),
            ).rejects.toThrow(error);

            expect(mockDependencies.reportError).toHaveBeenCalledTimes(1);
            expect(mockDependencies.reportError).toHaveBeenCalledWith(error);
        });

        it('should publish to the retry topic from main queue if the useRetryTopic flag is true and the error is classified as retryable', async () => {
            const RETRY_TOPIC = 'retry-topic';

            const mockRetryTopic = {
                publishMessage: vi.fn(),
            } as unknown as Topic;

            mockPubSubClient = {
                projectId: PROJECT_ID,
                topic: vi.fn((topic) => {
                    if (topic === RETRY_TOPIC) {
                        return mockRetryTopic;
                    }

                    throw new Error(`Unexpected topic: ${topic}`);
                }),
            } as unknown as PubSub;

            const mq = new GCloudPubSubPushMessageQueue(
                mockLogger,
                mockPubSubClient,
                mockDependencies,
                TOPIC,
                true,
                RETRY_TOPIC,
            );

            const error = new Error('Failed to handle message');
            const handler = vi.fn().mockRejectedValue(error);

            mq.listen(handler);

            // Message from main queue (no isRetry attribute)
            await mq.handleMessage({
                id: 'abc123',
                data: {
                    id: 'abc123',
                },
                attributes: {
                    fedifyId: 'abc123',
                },
            });

            expect(mockRetryTopic.publishMessage).toHaveBeenCalledTimes(1);
            expect(mockRetryTopic.publishMessage).toHaveBeenCalledWith({
                json: {
                    id: 'abc123',
                },
                attributes: {
                    fedifyId: 'abc123',
                    isRetry: 'true',
                },
            });
        });

        it('should throw error from retry queue to let GCP handle exponential backoff', async () => {
            const RETRY_TOPIC = 'retry-topic';

            const mockRetryTopic = {
                publishMessage: vi.fn(),
            } as unknown as Topic;

            mockPubSubClient = {
                projectId: PROJECT_ID,
                topic: vi.fn((topic) => {
                    if (topic === RETRY_TOPIC) {
                        return mockRetryTopic;
                    }

                    throw new Error(`Unexpected topic: ${topic}`);
                }),
            } as unknown as PubSub;

            const mq = new GCloudPubSubPushMessageQueue(
                mockLogger,
                mockPubSubClient,
                mockDependencies,
                TOPIC,
                true,
                RETRY_TOPIC,
            );

            const error = new Error('Failed to handle message');
            const handler = vi.fn().mockRejectedValue(error);

            mq.listen(handler);

            // Message from retry queue (has isRetry attribute)
            await expect(
                mq.handleMessage(
                    {
                        id: 'abc123',
                        data: {
                            id: 'abc123',
                        },
                        attributes: {
                            fedifyId: 'abc123',
                            isRetry: 'true',
                        },
                    },
                    1, // Even on first delivery attempt from retry queue
                ),
            ).rejects.toThrow(error);

            // Should not publish to retry topic
            expect(mockRetryTopic.publishMessage).not.toHaveBeenCalled();
        });

        it('should not publish to the retry topic if the useRetryTopic flag is true and the error is classified as non-retryable', async () => {
            const RETRY_TOPIC = 'retry-topic';

            const mockRetryTopic = {
                publishMessage: vi.fn(),
            } as unknown as Topic;

            mockPubSubClient = {
                projectId: PROJECT_ID,
                topic: vi.fn((topic) => {
                    if (topic === RETRY_TOPIC) {
                        return mockRetryTopic;
                    }

                    throw new Error(`Unexpected topic: ${topic}`);
                }),
            } as unknown as PubSub;

            const mq = new GCloudPubSubPushMessageQueue(
                mockLogger,
                mockPubSubClient,
                mockDependencies,
                TOPIC,
                true,
                RETRY_TOPIC,
            );

            const error = new Error(
                'Failed to send activity https://example.com/activity/123 to https://other.com/inbox (403 Forbidden):\nForbidden',
            );

            const handler = vi.fn().mockRejectedValue(error);

            mq.listen(handler);

            await mq.handleMessage({
                id: 'abc123',
                data: {
                    id: 'abc123',
                },
                attributes: {
                    fedifyId: 'abc123',
                },
            });

            expect(mockRetryTopic.publishMessage).not.toHaveBeenCalled();
        });

        it('should report an error if the error classified as reportable', async () => {
            const mq = new GCloudPubSubPushMessageQueue(
                mockLogger,
                mockPubSubClient,
                mockDependencies,
                TOPIC,
            );

            const error = new Error('Failed to handle message');
            const handler = vi.fn().mockRejectedValue(error);

            mq.listen(handler);

            try {
                await mq.handleMessage({
                    id: 'abc123',
                    data: {
                        id: 'abc123',
                    },
                    attributes: {},
                });

                throw new Error('Expected error to be thrown');
            } catch (err) {
                expect(mockDependencies.reportError).toHaveBeenCalledTimes(1);
                expect(mockDependencies.reportError).toHaveBeenCalledWith(err);
            }
        });

        it('should record a permanent delivery failure for non-retryable errors', async () => {
            const RETRY_TOPIC = 'retry-topic';

            const mockRetryTopic = {
                publishMessage: vi.fn(),
            } as unknown as Topic;

            mockPubSubClient = {
                projectId: PROJECT_ID,
                topic: vi.fn((topic) => {
                    if (topic === RETRY_TOPIC) {
                        return mockRetryTopic;
                    }

                    throw new Error(`Unexpected topic: ${topic}`);
                }),
            } as unknown as PubSub;

            const mq = new GCloudPubSubPushMessageQueue(
                mockLogger,
                mockPubSubClient,
                mockDependencies,
                TOPIC,
                true,
                RETRY_TOPIC,
            );

            const error = new Error(
                'Failed to send activity https://example.com/activity/123 to https://other.com/inbox (403 Forbidden):\nForbidden',
            );

            const handler = vi.fn().mockRejectedValue(error);

            mq.listen(handler);

            await mq.handleMessage({
                id: 'abc123',
                data: {
                    id: 'abc123',
                    type: 'outbox',
                    inbox: 'https://other.com/inbox',
                },
                attributes: {
                    fedifyId: 'abc123',
                },
            });

            expect(
                mockDependencies.recordPermanentDeliveryFailure,
            ).toHaveBeenCalledWith(
                {
                    id: 'abc123',
                    type: 'outbox',
                    inbox: 'https://other.com/inbox',
                },
                error,
            );
        });

        it('should not try and handle a retryable error as a permanent failure', async () => {
            const RETRY_TOPIC = 'retry-topic';

            const mockRetryTopic = {
                publishMessage: vi.fn(),
            } as unknown as Topic;

            mockPubSubClient = {
                projectId: PROJECT_ID,
                topic: vi.fn((topic) => {
                    if (topic === RETRY_TOPIC) {
                        return mockRetryTopic;
                    }

                    throw new Error(`Unexpected topic: ${topic}`);
                }),
            } as unknown as PubSub;

            const mq = new GCloudPubSubPushMessageQueue(
                mockLogger,
                mockPubSubClient,
                mockDependencies,
                TOPIC,
                true,
                RETRY_TOPIC,
            );

            // This is a retryable error (500 status code)
            const error = new Error(
                'Failed to send activity https://example.com/activity/123 to https://other.com/inbox (500 Internal Server Error):\nServer Error',
            );

            const handler = vi.fn().mockRejectedValue(error);

            mq.listen(handler);

            await mq.handleMessage({
                id: 'abc123',
                data: {
                    id: 'abc123',
                    type: 'outbox',
                    inbox: 'https://other.com/inbox',
                },
                attributes: {
                    fedifyId: 'abc123',
                },
            });

            // Should publish to retry topic for retryable errors
            expect(mockRetryTopic.publishMessage).toHaveBeenCalledTimes(1);
            expect(mockRetryTopic.publishMessage).toHaveBeenCalledWith({
                json: {
                    id: 'abc123',
                    type: 'outbox',
                    inbox: 'https://other.com/inbox',
                },
                attributes: {
                    fedifyId: 'abc123',
                    isRetry: 'true',
                },
            });

            // Should NOT call permanent failure handling for retryable errors
            expect(
                mockDependencies.recordPermanentDeliveryFailure,
            ).not.toHaveBeenCalled();
        });

        it('should not retry a message if the delivery attempt count is >= the max delivery attempts AND the error is not reportable', async () => {
            const RETRY_TOPIC = 'retry-topic';

            const mockRetryTopic = {
                publishMessage: vi.fn(),
            } as unknown as Topic;

            mockPubSubClient = {
                projectId: PROJECT_ID,
                topic: vi.fn((topic) => {
                    if (topic === RETRY_TOPIC) {
                        return mockRetryTopic;
                    }

                    throw new Error(`Unexpected topic: ${topic}`);
                }),
            } as unknown as PubSub;

            const mq = new GCloudPubSubPushMessageQueue(
                mockLogger,
                mockPubSubClient,
                mockDependencies,
                TOPIC,
                true,
                RETRY_TOPIC,
                3, // max delivery attempts
            );

            const error = new Error('connect EHOSTUNREACH'); // Network connectivity error - not reportable
            const handler = vi.fn().mockRejectedValue(error);

            mq.listen(handler);

            await mq.handleMessage(
                {
                    id: 'abc123',
                    data: {
                        id: 'abc123',
                        type: 'outbox',
                        inbox: 'https://other.com/inbox',
                    },
                    attributes: {
                        fedifyId: 'abc123',
                    },
                },
                3,
            );

            // Should not retry since we are at max attempts
            expect(mockRetryTopic.publishMessage).not.toHaveBeenCalled();

            // Should handle as permanent failure
            expect(
                mockDependencies.recordPermanentDeliveryFailure,
            ).toHaveBeenCalledWith(
                {
                    id: 'abc123',
                    type: 'outbox',
                    inbox: 'https://other.com/inbox',
                },
                error,
            );
        });

        it('should not add a delivery failure if the delivery attempt count is >= the max delivery attempts AND the error is reportable', async () => {
            const RETRY_TOPIC = 'retry-topic';

            const mockRetryTopic = {
                publishMessage: vi.fn(),
            } as unknown as Topic;

            mockPubSubClient = {
                projectId: PROJECT_ID,
                topic: vi.fn((topic) => {
                    if (topic === RETRY_TOPIC) {
                        return mockRetryTopic;
                    }

                    throw new Error(`Unexpected topic: ${topic}`);
                }),
            } as unknown as PubSub;

            const mq = new GCloudPubSubPushMessageQueue(
                mockLogger,
                mockPubSubClient,
                mockDependencies,
                TOPIC,
                true,
                RETRY_TOPIC,
                3, // max delivery attempts
            );

            const error = new Error('Insert failed');
            const handler = vi.fn().mockRejectedValue(error);

            mq.listen(handler);

            await mq.handleMessage(
                {
                    id: 'abc123',
                    data: {
                        id: 'abc123',
                        type: 'outbox',
                        inbox: 'https://other.com/inbox',
                    },
                    attributes: {
                        fedifyId: 'abc123',
                    },
                },
                3,
            );

            // Should not retry since we are at max attempts
            expect(mockRetryTopic.publishMessage).not.toHaveBeenCalled();

            // Should not handle as permanent failure
            expect(
                mockDependencies.recordPermanentDeliveryFailure,
            ).not.toHaveBeenCalled();
        });
    });
});

describe('handlePushMessage', () => {
    const PROJECT_ID = 'test_project';
    const TOPIC = 'test_topic';

    let ctx: Context;
    let mockLogger: Logger;
    let mockPubSubClient: PubSub;
    let mockDependencies: MessageQueueAdapterDependencies;

    beforeEach(() => {
        ctx = {
            req: {
                json: vi.fn().mockResolvedValue({
                    message: {
                        message_id: 'abc123',
                        data: Buffer.from(
                            JSON.stringify({ id: 'abc123' }),
                        ).toString('base64'),
                        attributes: {},
                    },
                }),
            },
        } as unknown as Context;

        mockLogger = {
            info: vi.fn(),
            error: vi.fn(),
            warn: vi.fn(),
            debug: vi.fn(),
        } as unknown as Logger;

        mockPubSubClient = {
            projectId: PROJECT_ID,
        } as unknown as PubSub;

        mockDependencies = {
            reportError: vi.fn(),
            recordPermanentDeliveryFailure: vi.fn(),
        } as unknown as MessageQueueAdapterDependencies;
    });

    it('should return a 429 response if the message queue is not listening', async () => {
        const mq = new GCloudPubSubPushMessageQueue(
            mockLogger,
            mockPubSubClient,
            mockDependencies,
            TOPIC,
        );

        const handlePushMessage = createPushMessageHandler(mq, mockLogger);

        const result = await handlePushMessage(ctx);

        expect(result.status).toBe(429);
    });

    it('should return a 400 response if the incoming message data is invalid', async () => {
        const mq = new GCloudPubSubPushMessageQueue(
            mockLogger,
            mockPubSubClient,
            mockDependencies,
            TOPIC,
        );

        (ctx.req.json as Mock).mockResolvedValue({
            foo: 'bar',
        });

        mq.listen(vi.fn());

        const handlePushMessage = createPushMessageHandler(mq, mockLogger);

        const result = await handlePushMessage(ctx);

        expect(result.status).toBe(400);
    });

    it('should return a 400 response if the incoming message data cannot be parsed', async () => {
        const mq = new GCloudPubSubPushMessageQueue(
            mockLogger,
            mockPubSubClient,
            mockDependencies,
            TOPIC,
        );

        (ctx.req.json as Mock).mockResolvedValue({
            message: {
                message_id: 'abc123',
                data: 'definitely not base64 encoded json',
                attributes: {},
            },
        });

        mq.listen(vi.fn());

        const handlePushMessage = createPushMessageHandler(mq, mockLogger);

        const result = await handlePushMessage(ctx);

        expect(result.status).toBe(400);
    });

    it('should return a 200 response if the incoming message is successfully handled', async () => {
        const mq = new GCloudPubSubPushMessageQueue(
            mockLogger,
            mockPubSubClient,
            mockDependencies,
            TOPIC,
        );

        mq.listen(vi.fn().mockResolvedValue(undefined));

        const handlePushMessage = createPushMessageHandler(mq, mockLogger);

        const result = await handlePushMessage(ctx);

        expect(result.status).toBe(200);
    });

    it('should return a 500 response if the incoming message is not successfully handled', async () => {
        const mq = new GCloudPubSubPushMessageQueue(
            mockLogger,
            mockPubSubClient,
            mockDependencies,
            TOPIC,
        );

        mq.listen(
            vi.fn().mockRejectedValue(new Error('Failed to handle message')),
        );

        const handlePushMessage = createPushMessageHandler(mq, mockLogger);

        const result = await handlePushMessage(ctx);

        expect(result.status).toBe(500);
    });

    it('should handle messages with tracing context', async () => {
        const mq = new GCloudPubSubPushMessageQueue(
            mockLogger,
            mockPubSubClient,
            mockDependencies,
            TOPIC,
        );

        const messageData = {
            id: 'abc123',
            traceContext: {
                'sentry-trace': 'trace-123',
                baggage: 'baggage-data',
            },
        };

        (ctx.req.json as Mock).mockResolvedValue({
            message: {
                message_id: 'abc123',
                data: Buffer.from(JSON.stringify(messageData)).toString(
                    'base64',
                ),
                attributes: {
                    fedifyId: 'abc123',
                },
            },
        });

        const handler = vi.fn().mockResolvedValue(undefined);
        mq.listen(handler);

        const handlePushMessage = createPushMessageHandler(mq, mockLogger);

        const result = await handlePushMessage(ctx);

        expect(result.status).toBe(200);
        expect(handler).toHaveBeenCalledWith(
            expect.objectContaining({
                id: 'abc123',
                traceContext: expect.any(Object),
            }),
        );
    });
});
