import { isLocalEnvironment } from '@/helpers/environment';
import type {
    MessageQueueAdapter,
    MessageQueueAdapterDependencies,
    MessageQueueAdapterRoute,
} from '@/mq/adapter';
import {
    getFullTopic,
    initPubSubClient,
} from '@/mq/adapters/gcloud-pubsub/client';
import { GCloudPubSubEvents } from '@/mq/adapters/gcloud-pubsub/events';
import {
    createPushMessageHandler,
    GCloudPubSubPushMessageQueue,
} from '@/mq/adapters/gcloud-pubsub/mq';
import { createPubSubPushAuthMiddleware } from '@/mq/adapters/gcloud-pubsub/push-auth';

/**
 * Message queue adapter for GCloud Pub/Sub push subscriptions
 */
export function createGCloudPubSubAdapter(
    dependencies: MessageQueueAdapterDependencies,
): MessageQueueAdapter {
    const pubSubClient = initPubSubClient({
        host: process.env.MQ_PUBSUB_HOST || 'unknown_pubsub_host',
        isEmulator: !['staging', 'production'].includes(
            process.env.NODE_ENV || 'unknown_node_env',
        ),
        projectId: process.env.MQ_PUBSUB_PROJECT_ID || 'unknown_project_id',
    });

    const queue = new GCloudPubSubPushMessageQueue(
        dependencies.logger,
        pubSubClient,
        dependencies,
        getFullTopic(
            pubSubClient.projectId,
            process.env.MQ_PUBSUB_TOPIC_NAME || 'unknown_pubsub_topic_name',
        ),
        process.env.MQ_PUBSUB_USE_RETRY_TOPIC === 'true',
        getFullTopic(
            pubSubClient.projectId,
            process.env.MQ_PUBSUB_RETRY_TOPIC_NAME ||
                'unknown_pubsub_retry_topic_name',
        ),
        Number(process.env.MQ_PUBSUB_MAX_DELIVERY_ATTEMPTS) ||
            Number.POSITIVE_INFINITY,
    );

    const events = new GCloudPubSubEvents(
        pubSubClient,
        getFullTopic(
            pubSubClient.projectId,
            process.env.MQ_PUBSUB_GHOST_TOPIC_NAME ||
                'unknown_pubsub_ghost_topic_name',
        ),
        dependencies.logger,
        dependencies.reportError,
    );

    return {
        queue,
        publishEvent: (event) => events.publish(event),
        listenEvents: (handler) => events.listen(handler),
        routes: getPushRoutes(queue, events, dependencies),
    };
}

function getPushRoutes(
    queue: GCloudPubSubPushMessageQueue,
    events: GCloudPubSubEvents,
    dependencies: MessageQueueAdapterDependencies,
): MessageQueueAdapterRoute[] {
    const audience = process.env.PUBSUB_PUSH_AUDIENCE;
    const serviceAccountEmail = process.env.PUBSUB_PUSH_SERVICE_ACCOUNT;

    const middleware =
        audience && serviceAccountEmail
            ? [
                  createPubSubPushAuthMiddleware({
                      audience,
                      serviceAccountEmail,
                  }),
              ]
            : [];

    // Only the queue services are configured to receive Pub/Sub pushes. Local
    // environments use the Pub/Sub emulator, which does not sign its pushes
    if (middleware.length === 0 && !isLocalEnvironment(process.env.NODE_ENV)) {
        return [];
    }

    return [
        {
            path: '/.ghost/activitypub/pubsub/ghost/push',
            middleware,
            handler: events.handlePushMessage,
        },
        {
            path: '/.ghost/activitypub/pubsub/fedify/push',
            middleware,
            handler: createPushMessageHandler(queue, dependencies.logger),
        },
    ];
}
