import type { Federation, KvStore } from '@fedify/fedify';
import type { Logger } from '@logtape/logtape';
import * as Sentry from '@sentry/node';

import type { FedifyContextFactory } from '@/activitypub/fedify-context.factory';
import type { ContextData } from '@/app';
import { AsyncEvents } from '@/core/events';
import type { EventSerializer, SerializableEvent } from '@/events/event';
import { createFedifyCtxForHost } from '@/helpers/fedify';
import type { MessageQueueAdapter, QueuedEvent } from '@/mq/adapter';

/**
 * Events that go through the message queue adapter's events channel, so
 * they are handled by whichever instance picks them up
 */
export class QueuedEvents extends AsyncEvents {
    constructor(
        private readonly mqAdapter: MessageQueueAdapter,
        private readonly eventSerializer: EventSerializer,
        private readonly fedify: Federation<ContextData>,
        private readonly fedifyContextFactory: FedifyContextFactory,
        private readonly kv: KvStore,
        private readonly logging: Logger,
    ) {
        super();
    }

    async emitAsync(name: string, event: SerializableEvent, host: string) {
        try {
            await this.mqAdapter.publishEvent({
                name,
                host,
                data: this.eventSerializer.serialize(event),
            });

            return true;
        } catch (error) {
            Sentry.captureException(error);

            this.logging.error('Failed to publish event [{event}]: {error}', {
                event: name,
                error: error instanceof Error ? error.message : String(error),
            });

            return false;
        }
    }

    /**
     * Start handling events from the events channel
     */
    listen() {
        this.mqAdapter.listenEvents((event) => this.handle(event));
    }

    private async handle(queuedEvent: QueuedEvent) {
        // Incoming events are not tied to a request for the event's host, so
        // the Fedify context for that host is constructed here
        const hostFedifyCtx = createFedifyCtxForHost(
            this.fedify,
            queuedEvent.host,
            {
                globaldb: this.kv,
                logger: this.logging,
            },
        );

        await this.fedifyContextFactory.registerContext(
            hostFedifyCtx,
            async () => {
                const event = this.eventSerializer.deserialize(
                    queuedEvent.name,
                    queuedEvent.data,
                );

                const results = await Promise.allSettled(
                    this.listeners(queuedEvent.name).map((handler) =>
                        handler(event),
                    ),
                );

                for (const result of results) {
                    if (result.status === 'rejected') {
                        Sentry.captureException(result.reason);

                        this.logging.error(
                            'Event handler for [{event}] on host [{host}] failed: {error}',
                            {
                                event: queuedEvent.name,
                                host: queuedEvent.host,
                                error: result.reason,
                            },
                        );
                    }
                }
            },
        );
    }
}
