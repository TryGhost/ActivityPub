import type { PubSub } from '@google-cloud/pubsub';
import type { Logger } from '@logtape/logtape';
import type { Context } from 'hono';
import { z } from 'zod';

import type { QueuedEvent, QueuedEventHandler } from '@/mq/adapter';

export const PUBSUB_MESSAGE_ATTR_EVENT_HOST = 'event_host';
export const PUBSUB_MESSAGE_ATTR_EVENT_NAME = 'event_name';

const IncomingMessagePayloadSchema = z.object({
    message: z.object({
        data: z.string(),
        attributes: z.record(z.string(), z.string()),
    }),
});

/**
 * Events channel on a GCloud Pub/Sub topic with a push subscription
 */
export class GCloudPubSubEvents {
    private handler?: QueuedEventHandler;

    constructor(
        private readonly pubSubClient: PubSub,
        private readonly topic: string,
        private readonly logger: Logger,
        private readonly reportError: (error: Error) => void,
    ) {}

    async publish(event: QueuedEvent): Promise<void> {
        await this.pubSubClient.topic(this.topic).publishMessage({
            json: event.data,
            attributes: {
                [PUBSUB_MESSAGE_ATTR_EVENT_NAME]: event.name,
                [PUBSUB_MESSAGE_ATTR_EVENT_HOST]: event.host,
            },
        });
    }

    listen(handler: QueuedEventHandler): void {
        this.handler = handler;
    }

    /**
     * Handle an incoming message from the push subscription. A non-2xx
     * response makes Pub/Sub redeliver the message
     */
    handlePushMessage = async (ctx: Context): Promise<Response> => {
        let payload: z.infer<typeof IncomingMessagePayloadSchema>;

        try {
            payload = IncomingMessagePayloadSchema.parse(await ctx.req.json());

            if (!payload.message.attributes[PUBSUB_MESSAGE_ATTR_EVENT_NAME]) {
                throw new Error(
                    `[${PUBSUB_MESSAGE_ATTR_EVENT_NAME}] missing from payload`,
                );
            }

            if (!payload.message.attributes[PUBSUB_MESSAGE_ATTR_EVENT_HOST]) {
                throw new Error(
                    `[${PUBSUB_MESSAGE_ATTR_EVENT_HOST}] missing from payload`,
                );
            }
        } catch {
            return new Response(null, { status: 400 });
        }

        try {
            if (this.handler === undefined) {
                throw new Error('Not listening for events');
            }

            await this.handler({
                name: payload.message.attributes[
                    PUBSUB_MESSAGE_ATTR_EVENT_NAME
                ],
                host: payload.message.attributes[
                    PUBSUB_MESSAGE_ATTR_EVENT_HOST
                ],
                data: decodeData(payload.message.data),
            });

            return new Response(null, { status: 200 });
        } catch (error) {
            this.reportError(error as Error);

            this.logger.error(
                'Failed to handle incoming Pub/Sub message: {error}',
                {
                    error,
                    message: payload.message,
                },
            );

            return new Response(null, { status: 500 });
        }
    };
}

function decodeData(data: string): Record<string, unknown> {
    try {
        const decodedData = JSON.parse(Buffer.from(data, 'base64').toString());

        if (
            typeof decodedData !== 'object' ||
            decodedData === null ||
            Array.isArray(decodedData)
        ) {
            throw new Error('Not a valid object');
        }

        return decodedData;
    } catch (error) {
        throw new Error(
            `Incoming message data could not be decoded: ${error instanceof Error ? error.message : String(error)}`,
        );
    }
}
