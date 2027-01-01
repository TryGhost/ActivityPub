import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Logger } from '@logtape/logtape';
import * as Sentry from '@sentry/node';

import type { AccountService } from '@/account/account.service';
import { DeliveryFailures } from '@/mq/delivery-failures';

vi.mock('@sentry/node', () => ({
    captureException: vi.fn(),
}));

describe('DeliveryFailures', () => {
    let accountService: AccountService;
    let logging: Logger;
    let deliveryFailures: DeliveryFailures;

    beforeEach(() => {
        vi.clearAllMocks();

        accountService = {
            recordDeliveryFailure: vi.fn().mockResolvedValue(undefined),
            clearDeliveryFailure: vi.fn().mockResolvedValue(undefined),
        } as unknown as AccountService;
        logging = {
            info: vi.fn(),
            error: vi.fn(),
        } as unknown as Logger;

        deliveryFailures = new DeliveryFailures(accountService, logging);
    });

    describe('record', () => {
        it('should record a delivery failure for the inbox of an outbox message', async () => {
            const error = new Error('403 Forbidden');

            await deliveryFailures.record(
                {
                    id: 'abc123',
                    type: 'outbox',
                    inbox: 'https://other.com/inbox',
                },
                error,
            );

            expect(accountService.recordDeliveryFailure).toHaveBeenCalledWith(
                new URL('https://other.com/inbox'),
                '403 Forbidden',
            );
        });

        it('should not record a delivery failure when the message type is not outbox', async () => {
            await deliveryFailures.record(
                {
                    id: 'abc123',
                    type: 'inbox',
                    inbox: 'https://other.com/inbox',
                },
                new Error('403 Forbidden'),
            );

            expect(accountService.recordDeliveryFailure).not.toHaveBeenCalled();
        });

        it('should not record a delivery failure when the message inbox is not a string', async () => {
            await deliveryFailures.record(
                {
                    id: 'abc123',
                    type: 'outbox',
                    inbox: { url: 'https://other.com/inbox' },
                },
                new Error('403 Forbidden'),
            );

            expect(accountService.recordDeliveryFailure).not.toHaveBeenCalled();
        });

        it('should report an error from recording instead of throwing it', async () => {
            const error = new Error('Database unavailable');
            vi.mocked(accountService.recordDeliveryFailure).mockRejectedValue(
                error,
            );

            await expect(
                deliveryFailures.record(
                    {
                        id: 'abc123',
                        type: 'outbox',
                        inbox: 'https://other.com/inbox',
                    },
                    new Error('403 Forbidden'),
                ),
            ).resolves.toBeUndefined();

            expect(Sentry.captureException).toHaveBeenCalledWith(error);
        });
    });

    describe('recordForInbox', () => {
        it('should record a delivery failure for the inbox', async () => {
            await deliveryFailures.recordForInbox(
                new URL('https://other.com/inbox'),
                new Error('410 Gone'),
            );

            expect(accountService.recordDeliveryFailure).toHaveBeenCalledWith(
                new URL('https://other.com/inbox'),
                '410 Gone',
            );
        });

        it('should report an error from recording instead of throwing it', async () => {
            const error = new Error('Database unavailable');
            vi.mocked(accountService.recordDeliveryFailure).mockRejectedValue(
                error,
            );

            await expect(
                deliveryFailures.recordForInbox(
                    new URL('https://other.com/inbox'),
                    new Error('410 Gone'),
                ),
            ).resolves.toBeUndefined();

            expect(Sentry.captureException).toHaveBeenCalledWith(error);
        });
    });

    describe('clear', () => {
        it('should clear the delivery failures of the inbox of an outbox message', async () => {
            await deliveryFailures.clear({
                id: 'abc123',
                type: 'outbox',
                inbox: 'https://other.com/inbox',
            });

            expect(accountService.clearDeliveryFailure).toHaveBeenCalledWith(
                new URL('https://other.com/inbox'),
            );
        });

        it('should not clear delivery failures when the message type is not outbox', async () => {
            await deliveryFailures.clear({
                id: 'abc123',
                type: 'inbox',
                inbox: 'https://other.com/inbox',
            });

            expect(accountService.clearDeliveryFailure).not.toHaveBeenCalled();
        });

        it('should not clear delivery failures when the message inbox is not a string', async () => {
            await deliveryFailures.clear({
                id: 'abc123',
                type: 'outbox',
                inbox: { url: 'https://other.com/inbox' },
            });

            expect(accountService.clearDeliveryFailure).not.toHaveBeenCalled();
        });

        it('should report an error from clearing instead of throwing it', async () => {
            const error = new Error('Database unavailable');
            vi.mocked(accountService.clearDeliveryFailure).mockRejectedValue(
                error,
            );

            await expect(
                deliveryFailures.clear({
                    id: 'abc123',
                    type: 'outbox',
                    inbox: 'https://other.com/inbox',
                }),
            ).resolves.toBeUndefined();

            expect(Sentry.captureException).toHaveBeenCalledWith(error);
        });
    });
});
