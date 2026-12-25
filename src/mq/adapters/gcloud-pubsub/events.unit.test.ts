import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { PubSub } from '@google-cloud/pubsub';
import type { Logger } from '@logtape/logtape';
import type { Context } from 'hono';

import { GCloudPubSubEvents } from '@/mq/adapters/gcloud-pubsub/events';

function encode(data: unknown) {
    return Buffer.from(JSON.stringify(data)).toString('base64');
}

function createContext(payload: unknown) {
    return {
        req: {
            json: vi.fn().mockResolvedValue(payload),
        },
    } as unknown as Context;
}

function createPayload(
    data: string,
    attributes: Record<string, string> = {
        event_host: 'example.com',
        event_name: 'foo',
    },
) {
    return { message: { data, attributes } };
}

describe('GCloudPubSubEvents', () => {
    describe('handlePushMessage', () => {
        let logger: Logger;
        let reportError: (error: Error) => void;
        let events: GCloudPubSubEvents;

        beforeEach(() => {
            logger = { error: vi.fn() } as unknown as Logger;
            reportError = vi.fn();
            events = new GCloudPubSubEvents(
                {} as PubSub,
                'ghost-topic',
                logger,
                reportError,
            );
        });

        it('should pass the decoded event to the handler and return 200', async () => {
            const handler = vi.fn().mockResolvedValue(undefined);
            events.listen(handler);

            const response = await events.handlePushMessage(
                createContext(createPayload(encode({ id: 123 }))),
            );

            expect(response.status).toBe(200);
            expect(handler).toHaveBeenCalledWith({
                name: 'foo',
                host: 'example.com',
                data: { id: 123 },
            });
        });

        it('should return 400 when the payload is invalid', async () => {
            const handler = vi.fn();
            events.listen(handler);

            const response = await events.handlePushMessage(createContext(''));

            expect(response.status).toBe(400);
            expect(handler).not.toHaveBeenCalled();
        });

        it('should return 400 when the event host is missing from the payload', async () => {
            const handler = vi.fn();
            events.listen(handler);

            const response = await events.handlePushMessage(
                createContext(
                    createPayload(encode({ id: 123 }), { event_name: 'foo' }),
                ),
            );

            expect(response.status).toBe(400);
            expect(handler).not.toHaveBeenCalled();
        });

        it('should return 400 when the event name is missing from the payload', async () => {
            const handler = vi.fn();
            events.listen(handler);

            const response = await events.handlePushMessage(
                createContext(
                    createPayload(encode({ id: 123 }), {
                        event_host: 'example.com',
                    }),
                ),
            );

            expect(response.status).toBe(400);
            expect(handler).not.toHaveBeenCalled();
        });

        it('should return 500 without calling the handler when the data is not an object', async () => {
            const handler = vi.fn();
            events.listen(handler);

            const response = await events.handlePushMessage(
                createContext(createPayload(encode([1, 2, 3]))),
            );

            expect(response.status).toBe(500);
            expect(handler).not.toHaveBeenCalled();
            expect(reportError).toHaveBeenCalledWith(
                expect.objectContaining({
                    message:
                        'Incoming message data could not be decoded: Not a valid object',
                }),
            );
        });

        it('should return 500 and report the error when the handler fails', async () => {
            const error = new Error('Something went wrong!');
            events.listen(vi.fn().mockRejectedValue(error));

            const response = await events.handlePushMessage(
                createContext(createPayload(encode({ id: 123 }))),
            );

            expect(response.status).toBe(500);
            expect(reportError).toHaveBeenCalledWith(error);
            expect(logger.error).toHaveBeenCalledWith(
                'Failed to handle incoming Pub/Sub message: {error}',
                expect.objectContaining({ error }),
            );
        });

        it('should return 500 when nothing listens for events yet', async () => {
            const response = await events.handlePushMessage(
                createContext(createPayload(encode({ id: 123 }))),
            );

            expect(response.status).toBe(500);
        });
    });
});
