import { beforeEach, describe, expect, it, type Mock, vi } from 'vitest';

import type { MessageQueue } from '@fedify/fedify';
import type { Logger } from '@logtape/logtape';

import type { AccountService } from '@/account/account.service';
import type { DeliveryFailures } from '@/mq/delivery-failures';
import { FederationQueue } from '@/mq/federation-queue';

vi.mock('@sentry/node', () => ({
    captureException: vi.fn(),
}));

describe('FederationQueue', () => {
    let innerQueue: MessageQueue;
    let accountService: AccountService;
    let deliveryFailures: DeliveryFailures;
    let logging: Logger;
    let queue: FederationQueue;

    beforeEach(() => {
        innerQueue = {
            enqueue: vi.fn().mockResolvedValue(undefined),
            listen: vi.fn().mockResolvedValue(undefined),
        };
        accountService = {
            getActiveDeliveryBackoff: vi.fn().mockResolvedValue(null),
            shouldDeliverActivity: vi.fn().mockResolvedValue(true),
        } as unknown as AccountService;
        deliveryFailures = {
            clear: vi.fn().mockResolvedValue(undefined),
        } as unknown as DeliveryFailures;
        logging = {
            info: vi.fn(),
            warn: vi.fn(),
            error: vi.fn(),
        } as unknown as Logger;

        queue = new FederationQueue(
            innerQueue,
            accountService,
            deliveryFailures,
            logging,
        );
    });

    describe('enqueue', () => {
        it('should drop Move activities destined for internal Ghost inboxes', async () => {
            (accountService.shouldDeliverActivity as Mock).mockResolvedValue(
                false,
            );

            const inbox = 'https://alice.test/.ghost/activitypub/inbox/index';
            const message = {
                id: 'move-123',
                type: 'outbox',
                inbox,
                activity: { type: 'Move' },
            };

            await queue.enqueue(message);

            expect(accountService.shouldDeliverActivity).toHaveBeenCalledWith(
                new URL(inbox),
            );
            expect(innerQueue.enqueue).not.toHaveBeenCalled();
            expect(logging.info).toHaveBeenCalledWith(
                expect.stringContaining(
                    'due to inbox URL being an internal account',
                ),
                expect.objectContaining({ fedifyId: message.id }),
            );
        });

        it('should still enqueue Move activities to external inboxes', async () => {
            const message = {
                id: 'move-456',
                type: 'outbox',
                inbox: 'https://mastodon.social/inbox',
                activity: { type: 'Move' },
            };

            await queue.enqueue(message);

            expect(accountService.shouldDeliverActivity).not.toHaveBeenCalled();
            expect(innerQueue.enqueue).toHaveBeenCalledWith(message, undefined);
        });

        it('should drop outbox messages with active backoff', async () => {
            const activeBackoff = {
                backoffUntil: new Date(Date.now() + 3600000),
                backoffSeconds: 3600,
            };

            (accountService.getActiveDeliveryBackoff as Mock).mockResolvedValue(
                activeBackoff,
            );

            const message = {
                id: 'abc123',
                type: 'outbox',
                inbox: 'https://example.com/inbox',
            };

            await queue.enqueue(message);

            expect(
                accountService.getActiveDeliveryBackoff,
            ).toHaveBeenCalledWith(new URL('https://example.com/inbox'));
            expect(innerQueue.enqueue).not.toHaveBeenCalled();
            expect(logging.warn).toHaveBeenCalledWith(
                expect.stringContaining('Dropping message'),
                expect.objectContaining({
                    fedifyId: message.id,
                    inboxUrl: 'https://example.com/inbox',
                    backoffUntil: activeBackoff.backoffUntil.toISOString(),
                    backoffSeconds: activeBackoff.backoffSeconds,
                }),
            );
        });

        it('should enqueue outbox messages without active backoff, passing the options through', async () => {
            const message = {
                id: 'abc123',
                type: 'outbox',
                inbox: 'https://example.com/inbox',
            };
            const options = { orderingKey: 'key' };

            await queue.enqueue(message, options);

            expect(
                accountService.getActiveDeliveryBackoff,
            ).toHaveBeenCalledWith(new URL('https://example.com/inbox'));
            expect(innerQueue.enqueue).toHaveBeenCalledWith(message, options);
        });

        it('should enqueue outbox messages when the backoff check fails', async () => {
            (accountService.getActiveDeliveryBackoff as Mock).mockRejectedValue(
                new Error('Database unavailable'),
            );

            const message = {
                id: 'abc123',
                type: 'outbox',
                inbox: 'https://example.com/inbox',
            };

            await queue.enqueue(message);

            expect(innerQueue.enqueue).toHaveBeenCalledWith(message, undefined);
        });

        it('should drop outbox messages whose inbox is not a valid URL', async () => {
            await queue.enqueue({
                id: 'abc123',
                type: 'outbox',
                inbox: 'not a url',
            });

            expect(innerQueue.enqueue).not.toHaveBeenCalled();
        });

        it('should enqueue non-outbox messages without checking backoff', async () => {
            const message = {
                id: 'abc123',
                type: 'inbox',
                inbox: 'https://example.com/inbox',
            };

            await queue.enqueue(message);

            expect(
                accountService.getActiveDeliveryBackoff,
            ).not.toHaveBeenCalled();
            expect(innerQueue.enqueue).toHaveBeenCalledWith(message, undefined);
        });
    });

    describe('listen', () => {
        function listenAndGetInnerHandler(
            handler: (message: unknown) => Promise<void>,
        ) {
            queue.listen(handler);

            return (innerQueue.listen as Mock).mock.calls[0][0] as (
                message: unknown,
            ) => Promise<void>;
        }

        it('should clear delivery failures after the message is handled', async () => {
            const handler = vi.fn().mockResolvedValue(undefined);
            const message = {
                id: 'abc123',
                type: 'outbox',
                inbox: 'https://other.com/inbox',
            };

            await listenAndGetInnerHandler(handler)(message);

            expect(handler).toHaveBeenCalledWith(message);
            expect(deliveryFailures.clear).toHaveBeenCalledWith(message);
        });

        it('should not clear delivery failures when handling the message fails', async () => {
            const error = new Error('Delivery failed');
            const handler = vi.fn().mockRejectedValue(error);

            await expect(
                listenAndGetInnerHandler(handler)({
                    id: 'abc123',
                    type: 'outbox',
                    inbox: 'https://other.com/inbox',
                }),
            ).rejects.toThrow(error);

            expect(deliveryFailures.clear).not.toHaveBeenCalled();
        });
    });

    // Fedify turns its circuit breaker on for queues without native retrial,
    // and the Pub/Sub queue drops the delayed messages that produces
    it.each([
        [true, true],
        [false, false],
        [undefined, false],
    ])(
        'should report nativeRetrial %s of the wrapped queue as %s',
        (nativeRetrial, expected) => {
            const wrapped = new FederationQueue(
                { ...innerQueue, nativeRetrial },
                accountService,
                deliveryFailures,
                logging,
            );

            expect(Boolean(wrapped.nativeRetrial)).toBe(expected);
        },
    );
});
