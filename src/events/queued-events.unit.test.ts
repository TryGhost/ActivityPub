import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Context, Federation, KvStore } from '@fedify/fedify';
import type { Logger } from '@logtape/logtape';
import * as Sentry from '@sentry/node';

import type { FedifyContextFactory } from '@/activitypub/fedify-context.factory';
import type { ContextData } from '@/app';
import { EventSerializer } from '@/events/event';
import { QueuedEvents } from '@/events/queued-events';
import { createFedifyCtxForHost } from '@/helpers/fedify';
import type { MessageQueueAdapter, QueuedEventHandler } from '@/mq/adapter';

vi.mock('@sentry/node', () => ({
    captureException: vi.fn(),
}));

vi.mock('@/helpers/fedify', () => ({
    createFedifyCtxForHost: vi.fn(),
}));

class TestEvent {
    constructor(readonly id: number) {}

    toJSON() {
        return { id: this.id };
    }

    static fromJSON(data: Record<string, unknown>) {
        if (typeof data.id !== 'number') {
            throw new Error('id must be a number');
        }

        return new TestEvent(data.id);
    }
}

describe('QueuedEvents', () => {
    let mqAdapter: MessageQueueAdapter;
    let eventSerializer: EventSerializer;
    let fedify: Federation<ContextData>;
    let fedifyContextFactory: FedifyContextFactory;
    let kv: KvStore;
    let logging: Logger;
    let events: QueuedEvents;

    beforeEach(() => {
        vi.clearAllMocks();

        mqAdapter = {
            publishEvent: vi.fn().mockResolvedValue(undefined),
            listenEvents: vi.fn(),
        } as unknown as MessageQueueAdapter;
        eventSerializer = new EventSerializer();
        eventSerializer.register('test.event', TestEvent);
        fedify = {} as Federation<ContextData>;
        fedifyContextFactory = {
            registerContext: vi.fn((_ctx, fn) => fn()),
        } as unknown as FedifyContextFactory;
        kv = {} as KvStore;
        logging = { error: vi.fn() } as unknown as Logger;

        events = new QueuedEvents(
            mqAdapter,
            eventSerializer,
            fedify,
            fedifyContextFactory,
            kv,
            logging,
        );
    });

    function startListening(): QueuedEventHandler {
        events.listen();

        return vi.mocked(mqAdapter.listenEvents).mock.calls[0][0];
    }

    describe('emitAsync', () => {
        it('should publish the serialized event through the adapter', async () => {
            const result = await events.emitAsync(
                'test.event',
                new TestEvent(123),
                'example.com',
            );

            expect(result).toBe(true);
            expect(mqAdapter.publishEvent).toHaveBeenCalledWith({
                name: 'test.event',
                host: 'example.com',
                data: { id: 123 },
            });
        });

        it('should return false and report the error when publishing fails', async () => {
            const error = new Error('Publish failed');
            vi.mocked(mqAdapter.publishEvent).mockRejectedValue(error);

            const result = await events.emitAsync(
                'test.event',
                new TestEvent(123),
                'example.com',
            );

            expect(result).toBe(false);
            expect(Sentry.captureException).toHaveBeenCalledWith(error);
            expect(logging.error).toHaveBeenCalledWith(
                'Failed to publish event [{event}]: {error}',
                { event: 'test.event', error: 'Publish failed' },
            );
        });

        it('should not call local listeners', async () => {
            const listener = vi.fn();
            events.on('test.event', listener);

            await events.emitAsync(
                'test.event',
                new TestEvent(123),
                'example.com',
            );

            expect(listener).not.toHaveBeenCalled();
        });
    });

    describe('incoming events', () => {
        it('should call every listener with the deserialized event inside a context for the event host', async () => {
            const hostCtx = { host: 'example.com' };
            vi.mocked(createFedifyCtxForHost).mockReturnValue(
                hostCtx as unknown as Context<ContextData>,
            );
            const listener1 = vi.fn().mockResolvedValue(undefined);
            const listener2 = vi.fn().mockResolvedValue(undefined);
            events.on('test.event', listener1);
            events.on('test.event', listener2);

            await startListening()({
                name: 'test.event',
                host: 'example.com',
                data: { id: 123 },
            });

            expect(createFedifyCtxForHost).toHaveBeenCalledWith(
                fedify,
                'example.com',
                { globaldb: kv, logger: logging },
            );
            expect(fedifyContextFactory.registerContext).toHaveBeenCalledWith(
                hostCtx,
                expect.any(Function),
            );
            expect(listener1).toHaveBeenCalledWith(new TestEvent(123));
            expect(listener2).toHaveBeenCalledWith(new TestEvent(123));
        });

        it('should log and report failed listeners without failing the event', async () => {
            const error1 = new Error('Listener 1 failed');
            const error3 = new Error('Listener 3 failed');
            const listener2 = vi.fn().mockResolvedValue(undefined);
            events.on('test.event', vi.fn().mockRejectedValue(error1));
            events.on('test.event', listener2);
            events.on('test.event', vi.fn().mockRejectedValue(error3));

            await expect(
                startListening()({
                    name: 'test.event',
                    host: 'example.com',
                    data: { id: 123 },
                }),
            ).resolves.toBeUndefined();

            expect(listener2).toHaveBeenCalled();
            expect(Sentry.captureException).toHaveBeenCalledWith(error1);
            expect(Sentry.captureException).toHaveBeenCalledWith(error3);
            expect(logging.error).toHaveBeenCalledTimes(2);
        });

        it('should fail the event when it cannot be deserialized', async () => {
            const listener = vi.fn();
            events.on('test.event', listener);

            await expect(
                startListening()({
                    name: 'test.event',
                    host: 'example.com',
                    data: { id: 'not-a-number' },
                }),
            ).rejects.toThrow('id must be a number');

            expect(listener).not.toHaveBeenCalled();
        });

        it('should fail the event when its name is unknown', async () => {
            await expect(
                startListening()({
                    name: 'unknown.event',
                    host: 'example.com',
                    data: {},
                }),
            ).rejects.toThrow('Unknown event [unknown.event]');
        });
    });
});
