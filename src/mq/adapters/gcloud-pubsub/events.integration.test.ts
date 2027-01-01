import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { type Message, PubSub, type Subscription } from '@google-cloud/pubsub';
import type { Logger } from '@logtape/logtape';

import {
    GCloudPubSubEvents,
    PUBSUB_MESSAGE_ATTR_EVENT_HOST,
    PUBSUB_MESSAGE_ATTR_EVENT_NAME,
} from '@/mq/adapters/gcloud-pubsub/events';

describe('GCloudPubSubEvents', () => {
    let pubSubClient: PubSub;
    let subscription: Subscription;

    beforeAll(async () => {
        if (!process.env.MQ_PUBSUB_HOST) {
            throw new Error('MQ_PUBSUB_HOST is not set');
        }

        if (!process.env.MQ_PUBSUB_PROJECT_ID) {
            throw new Error('MQ_PUBSUB_PROJECT_ID is not set');
        }

        if (!process.env.MQ_PUBSUB_GHOST_TOPIC_NAME) {
            throw new Error('MQ_PUBSUB_GHOST_TOPIC_NAME is not set');
        }

        pubSubClient = new PubSub({
            projectId: process.env.MQ_PUBSUB_PROJECT_ID,
            emulatorMode: true,
            apiEndpoint: process.env.MQ_PUBSUB_HOST,
        });

        [subscription] = await pubSubClient.createSubscription(
            process.env.MQ_PUBSUB_GHOST_TOPIC_NAME,
            'pubsub-events-test',
        );
    });

    afterAll(async () => {
        await subscription.delete();
    });

    it('should publish an event to Pub/Sub', async () => {
        const events = new GCloudPubSubEvents(
            pubSubClient,
            process.env.MQ_PUBSUB_GHOST_TOPIC_NAME!,
            { error: vi.fn() } as unknown as Logger,
            vi.fn(),
        );

        const messagePromise = new Promise<Message>((resolve) => {
            subscription.on('message', (message) => {
                message.ack();

                resolve(message);
            });
        });

        await events.publish({
            name: 'foo',
            host: 'example.com',
            data: { id: 123 },
        });

        const receivedMessage = await messagePromise;

        expect(JSON.parse(receivedMessage.data.toString())).toEqual({
            id: 123,
        });
        expect(receivedMessage.attributes).toEqual({
            [PUBSUB_MESSAGE_ATTR_EVENT_NAME]: 'foo',
            [PUBSUB_MESSAGE_ATTR_EVENT_HOST]: 'example.com',
        });
    });
});
