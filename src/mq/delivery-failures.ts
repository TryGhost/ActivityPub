import type { Logger } from '@logtape/logtape';
import * as Sentry from '@sentry/node';

import type { AccountService } from '@/account/account.service';
import { type FedifyMessage, toLoggableMessage } from '@/mq/message';

/**
 * Records the outcome of delivering outbox messages, which drives the
 * per-inbox delivery backoff that `FederationQueue` checks
 */
export class DeliveryFailures {
    constructor(
        private readonly accountService: AccountService,
        private readonly logging: Logger,
    ) {}

    /**
     * Record that delivering the message failed for good
     */
    async record(message: FedifyMessage, error: Error): Promise<void> {
        if (message.type !== 'outbox') {
            return;
        }

        if (typeof message.inbox !== 'string') {
            return;
        }

        this.logging.info(
            'Recording delivery failure [FedifyID: {fedifyId}]: {error}',
            {
                fedifyId: message.id,
                error,
                mq_message: toLoggableMessage(message),
            },
        );
        try {
            const inboxUrl = new URL(message.inbox);

            await this.accountService.recordDeliveryFailure(
                inboxUrl,
                error.message,
            );
        } catch (error) {
            this.logging.error(
                'Failed to record delivery failure [FedifyID: {fedifyId}]: {error}',
                {
                    fedifyId: message.id,
                    error,
                    mq_message: toLoggableMessage(message),
                },
            );

            Sentry.captureException(error);
        }
    }

    /**
     * Record that Fedify gave up delivering to the inbox, for queues where
     * Fedify does the retrying
     */
    async recordForInbox(inbox: URL, error: Error): Promise<void> {
        this.logging.info(
            'Recording delivery failure for inbox {inboxUrl}: {error}',
            { inboxUrl: inbox.href, error },
        );

        try {
            await this.accountService.recordDeliveryFailure(
                inbox,
                error.message,
            );
        } catch (error) {
            this.logging.error(
                'Failed to record delivery failure for inbox {inboxUrl}: {error}',
                { inboxUrl: inbox.href, error },
            );

            Sentry.captureException(error);
        }
    }

    /**
     * Clear the inbox's delivery failures after the message was handled
     */
    async clear(message: FedifyMessage): Promise<void> {
        if (message.type !== 'outbox') {
            return;
        }

        if (typeof message.inbox !== 'string') {
            return;
        }

        try {
            const inboxUrl = new URL(message.inbox);

            await this.accountService.clearDeliveryFailure(inboxUrl);
        } catch (error) {
            this.logging.error(
                `Failed to clear delivery failure [FedifyID: ${message.id}]: ${error}`,
                {
                    fedifyId: message.id,
                    error,
                    mq_message: toLoggableMessage(message),
                },
            );

            Sentry.captureException(error);
        }
    }
}
