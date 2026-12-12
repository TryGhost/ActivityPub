import type {
    MessageQueue,
    MessageQueueEnqueueOptions,
    MessageQueueListenOptions,
} from '@fedify/fedify';
import type { Logger } from '@logtape/logtape';
import * as Sentry from '@sentry/node';

import type { AccountService } from '@/account/account.service';
import { parseURL } from '@/core/url';
import type { DeliveryFailures } from '@/mq/delivery-failures';
import { type FedifyMessage, toLoggableMessage } from '@/mq/message';

/**
 * The queue Fedify uses, around the message queue adapter's queue. Applies
 * the delivery rules that hold whatever the transport: messages to internal
 * accounts and to inboxes in delivery backoff are dropped, and a handled
 * outbox message clears its inbox's delivery failures
 */
export class FederationQueue implements MessageQueue {
    readonly nativeRetrial?: boolean;

    constructor(
        private readonly queue: MessageQueue,
        private readonly accountService: AccountService,
        private readonly deliveryFailures: DeliveryFailures,
        private readonly logging: Logger,
    ) {
        this.nativeRetrial = queue.nativeRetrial;
    }

    async enqueue(
        message: FedifyMessage,
        options?: MessageQueueEnqueueOptions,
    ): Promise<void> {
        if (await this.shouldDrop(message)) {
            return;
        }

        await this.queue.enqueue(message, options);
    }

    listen(
        handler: (message: FedifyMessage) => Promise<void> | void,
        options?: MessageQueueListenOptions,
    ): Promise<void> {
        return this.queue.listen(async (message: FedifyMessage) => {
            await handler(message);

            await this.deliveryFailures.clear(message);
        }, options);
    }

    private async shouldDrop(message: FedifyMessage): Promise<boolean> {
        // Filter messages which send to an ActivityPub inbox
        if (message.type !== 'outbox' || typeof message.inbox !== 'string') {
            return false;
        }

        const inboxUrl = parseURL(message.inbox);

        if (!inboxUrl) {
            this.logging.error(
                `Message [FedifyID: ${message.id}] has an inbox URL that is not a valid URL: ${message.inbox}`,
                {
                    fedifyId: message.id,
                    mq_message: toLoggableMessage(message),
                },
            );

            return true;
        }

        const activityTypeIsHandledByDomain =
            message.activity?.type === 'Create' ||
            message.activity?.type === 'Like' ||
            message.activity?.type === 'Announce' ||
            message.activity?.type === 'Delete' ||
            message.activity?.type === 'Undo' ||
            message.activity?.type === 'Update' ||
            message.activity?.type === 'Move';

        if (
            activityTypeIsHandledByDomain &&
            process.env.FORCE_INTERNAL_ACTIVITY_DELIVERY !== 'true'
        ) {
            // Don't bother doing a DB lookup if the pathname doesn't even match
            if (inboxUrl.pathname.startsWith('/.ghost/activitypub')) {
                try {
                    const shouldDeliver =
                        await this.accountService.shouldDeliverActivity(
                            inboxUrl,
                        );

                    if (!shouldDeliver) {
                        this.logging.info(
                            `Dropping message [FedifyID: ${message.id}] due to inbox URL being an internal account: ${inboxUrl.href}`,
                            {
                                fedifyId: message.id,
                                mq_message: toLoggableMessage(message),
                            },
                        );

                        return true;
                    }
                } catch (error) {
                    this.logging.error(
                        `Failed to get account for message [FedifyID: ${message.id}]: ${error}`,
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

        // If the message is an outgoing message, and the account (resolved from the inbox URL) has an active delivery backoff, do not enqueue it
        try {
            const activeBackoff =
                await this.accountService.getActiveDeliveryBackoff(inboxUrl);

            if (activeBackoff) {
                this.logging.warn(
                    `Dropping message [FedifyID: ${message.id}] due to active delivery backoff for inbox: ${inboxUrl.href}. Backoff until: ${activeBackoff.backoffUntil.toISOString()}, Backoff seconds: ${activeBackoff.backoffSeconds}`,
                    {
                        fedifyId: message.id,
                        inboxUrl: inboxUrl.href,
                        backoffUntil: activeBackoff.backoffUntil.toISOString(),
                        backoffSeconds: activeBackoff.backoffSeconds,
                        mq_message: toLoggableMessage(message),
                    },
                );

                return true;
            }
        } catch (error) {
            this.logging.error(
                `Failed to check backoff for message [FedifyID: ${message.id}]: ${error}`,
                {
                    fedifyId: message.id,
                    error,
                    mq_message: toLoggableMessage(message),
                },
            );

            Sentry.captureException(error);

            // Continue with enqueuing if we can't check the backoff
        }

        return false;
    }
}
