import type { MessageQueue } from '@fedify/fedify';
import type { Logger } from '@logtape/logtape';
import type { Handler, MiddlewareHandler } from 'hono';

import type { FedifyMessage } from '@/mq/message';

/**
 * Event on the events channel, the transport behind `commandBus`
 */
export interface QueuedEvent {
    name: string;
    /**
     * Host of the site the event belongs to
     */
    host: string;
    /**
     * The event serialized with `EventSerializer`
     */
    data: Record<string, unknown>;
}

export type QueuedEventHandler = (event: QueuedEvent) => Promise<void>;

/**
 * POST route for an adapter whose transport pushes messages over HTTP
 */
export interface MessageQueueAdapterRoute {
    path: string;
    /**
     * Runs before the handler, e.g. to authenticate the push
     */
    middleware: MiddlewareHandler[];
    handler: Handler;
}

/**
 * Transport for the federation queue and the events channel. Delivery rules
 * (internal accounts, delivery backoff, recording failures) live in core and
 * apply to every adapter, see `FederationQueue`
 */
export interface MessageQueueAdapter {
    /**
     * Fedify queue for federation tasks. `nativeRetrial: true` means the
     * transport retries failed messages itself, so Fedify does not, and
     * Fedify's circuit breaker is turned off
     */
    readonly queue: MessageQueue;
    /**
     * Publish an event. Throw if it could not be published
     */
    publishEvent(event: QueuedEvent): Promise<void>;
    /**
     * Hand every incoming event to the handler. The handler throws when the
     * event could not be handled and should be retried
     */
    listenEvents(handler: QueuedEventHandler): void;
    /**
     * Routes to register, for transports that push messages. Pull-based
     * transports return none
     */
    readonly routes: MessageQueueAdapterRoute[];
}

export interface MessageQueueAdapterDependencies {
    logger: Logger;
    /**
     * Report an unexpected error (Sentry)
     */
    reportError(error: Error): void;
    /**
     * Record that delivering an outbox message failed for good, so its inbox
     * gets a delivery backoff. For adapters that retry natively: call it when
     * giving up on a message
     */
    recordPermanentDeliveryFailure(
        message: FedifyMessage,
        error: Error,
    ): Promise<void>;
}

/**
 * Default export of an adapter module
 */
export type MessageQueueAdapterFactory = (
    dependencies: MessageQueueAdapterDependencies,
) => MessageQueueAdapter | Promise<MessageQueueAdapter>;
