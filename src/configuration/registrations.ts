import { createFederation, type KvStore } from '@fedify/fedify';
import { RedisKvStore } from '@fedify/redis';
import { getLogger, type Logger } from '@logtape/logtape';
import * as Sentry from '@sentry/node';
import {
    type AwilixContainer,
    aliasTo,
    asClass,
    asFunction,
    asValue,
} from 'awilix';
import type { Knex } from 'knex';

import { KnexAccountRepository } from '@/account/account.repository.knex';
import { AccountService } from '@/account/account.service';
import { AccountMoveService } from '@/account/account-move.service';
import { CreateHandler } from '@/activity-handlers/create.handler';
import { DeleteHandler } from '@/activity-handlers/delete.handler';
import { FollowHandler } from '@/activity-handlers/follow.handler';
import { MoveHandler } from '@/activity-handlers/move.handler';
import { UpdateHandler } from '@/activity-handlers/update.handler';
import { FedifyContextFactory } from '@/activitypub/fedify-context.factory';
import { FediverseBridge } from '@/activitypub/fediverse-bridge';
import { FollowersService } from '@/activitypub/followers.service';
import { NodeInfoDispatcher } from '@/activitypub/nodeinfo.dispatcher';
import { NodeInfoService } from '@/activitypub/nodeinfo.service';
import { DeleteDispatcher } from '@/activitypub/object-dispatchers/delete.dispatcher';
import type { ContextData } from '@/app';
import { AsyncEvents } from '@/core/events';
import {
    actorDispatcher,
    createAcceptHandler,
    createAnnounceHandler,
    createFollowersCounter,
    createFollowersDispatcher,
    createFollowingCounter,
    createFollowingDispatcher,
    createLikeHandler,
    createOutboxCounter,
    createOutboxDispatcher,
    createUndoHandler,
    keypairDispatcher,
} from '@/dispatchers';
import { EventSerializer } from '@/events/event';
import { QueuedEvents } from '@/events/queued-events';
import { FeedService } from '@/feed/feed.service';
import { FeedUpdateService } from '@/feed/feed-update.service';
import { FlagService } from '@/flag/flag.service';
import { GhostPostService } from '@/ghost/ghost-post.service';
import { allowPrivateAddress, isLocalEnvironment } from '@/helpers/environment';
import { getSiteSettings } from '@/helpers/ghost';
import { createRedisConnection } from '@/helpers/redis';
import { AccountController } from '@/http/api/account.controller';
import { AtprotoDidController } from '@/http/api/atproto-did.controller';
import { BlockController } from '@/http/api/block.controller';
import { BlueskyController } from '@/http/api/bluesky.controller';
import { ClientConfigController } from '@/http/api/client-config.controller';
import { ExploreController } from '@/http/api/explore.controller';
import { FeedController } from '@/http/api/feed.controller';
import { FollowController } from '@/http/api/follow.controller';
import { LikeController } from '@/http/api/like.controller';
import { MediaController } from '@/http/api/media.controller';
import { NotificationController } from '@/http/api/notification.controller';
import { PostController } from '@/http/api/post.controller';
import { PreferencesController } from '@/http/api/preferences.controller';
import { RecommendationsController } from '@/http/api/recommendations.controller';
import { ReplyChainController } from '@/http/api/reply-chain.controller';
import { SearchController } from '@/http/api/search.controller';
import { SiteController } from '@/http/api/site.controller';
import { TopicController } from '@/http/api/topic.controller';
import { AccountFollowsView } from '@/http/api/views/account.follows.view';
import { AccountPostsView } from '@/http/api/views/account.posts.view';
import { AccountSearchView } from '@/http/api/views/account.search.view';
import { AccountView } from '@/http/api/views/account.view';
import { BlocksView } from '@/http/api/views/blocks.view';
import { ExploreView } from '@/http/api/views/explore.view';
import { RecommendationsView } from '@/http/api/views/recommendations.view';
import { ReplyChainView } from '@/http/api/views/reply.chain.view';
import { TopicView } from '@/http/api/views/topic.view';
import { WebFingerController } from '@/http/api/webfinger.controller';
import { WebhookController } from '@/http/api/webhook.controller';
import { HostDataContextLoader } from '@/http/host-data-context-loader';
import { AtprotoHandleResolver } from '@/integration/atproto-handle.resolver';
import { BlueskyService } from '@/integration/bluesky.service';
import { BlueskyApiClient } from '@/integration/bluesky-api.client';
import { BlueskyEventService } from '@/integration/bluesky-event.service';
import { BridgyFedClient } from '@/integration/bridgy-fed.client';
import { KnexKvStore } from '@/knex.kvstore';
import { ModerationService } from '@/moderation/moderation.service';
import type { MessageQueueAdapter } from '@/mq/adapter';
import { DeliveryFailures } from '@/mq/delivery-failures';
import { FederationQueue } from '@/mq/federation-queue';
import { DEFAULT_MQ_ADAPTER, loadMessageQueueAdapter } from '@/mq/load-adapter';
import { NotificationService } from '@/notification/notification.service';
import { NotificationEventService } from '@/notification/notification-event.service';
import { KnexPostRepository } from '@/post/post.repository.knex';
import { PostService } from '@/post/post.service';
import { PostInteractionCountsService } from '@/post/post-interaction-counts.service';
import { SiteService } from '@/site/site.service';
import { GCPStorageAdapter } from '@/storage/adapters/gcp-storage-adapter';
import { LocalStorageAdapter } from '@/storage/adapters/local-storage-adapter';
import { ImageProcessor } from '@/storage/image-processor';
import { ImageStorageService } from '@/storage/image-storage.service';
import { KnexUserRepository } from '@/user/user.repository.knex';
import { UserService } from '@/user/user.service';

export function registerDependencies(
    container: AwilixContainer,
    deps: {
        knex: Knex;
    },
) {
    container.register({
        logging: asFunction(() => {
            return getLogger(['activitypub']);
        }).singleton(),
        logger: aliasTo('logging'),
    });

    container.register('client', asValue(deps.knex));
    container.register('db', asValue(deps.knex));

    container.register({
        fedifyKv: asFunction((db: Knex, logging: Logger) => {
            const kvStoreType = process.env.FEDIFY_KV_STORE_TYPE || 'mysql';

            if (kvStoreType === 'redis') {
                logging.info('Using Redis KvStore for Fedify');

                return new RedisKvStore(createRedisConnection(logging));
            }

            logging.info('Using MySQL KvStore for Fedify');

            return KnexKvStore.create(db, 'key_value', logging);
        }).singleton(),
        kv: asFunction((db: Knex, logging: Logger) => {
            return KnexKvStore.create(db, 'key_value', logging);
        }).singleton(),
    });

    container.register('events', asValue(new AsyncEvents()));

    container.register('eventSerializer', asClass(EventSerializer).singleton());

    container.register(
        'deliveryFailures',
        asClass(DeliveryFailures).singleton(),
    );

    // `mqAdapter` is registered by `registerMessageQueueAdapter`
    if (process.env.USE_MQ === 'true') {
        container.register('commandBus', asClass(QueuedEvents).singleton());

        container.register(
            'queue',
            asFunction(
                (
                    mqAdapter: MessageQueueAdapter,
                    accountService: AccountService,
                    deliveryFailures: DeliveryFailures,
                    logging: Logger,
                ) => {
                    return new FederationQueue(
                        mqAdapter.queue,
                        accountService,
                        deliveryFailures,
                        logging,
                    );
                },
            ).singleton(),
        );
    } else {
        container.register('commandBus', asValue(new AsyncEvents()));
        container.register('queue', asValue(undefined));
    }

    container.register('flagService', asValue(new FlagService([])));

    container.register(
        'fedify',
        asFunction(
            (
                fedifyKv: KvStore,
                queue: FederationQueue | undefined,
                deliveryFailures: DeliveryFailures,
            ) => {
                const fedify = createFederation<ContextData>({
                    kv: fedifyKv,
                    queue,
                    manuallyStartQueue:
                        process.env.MANUALLY_START_QUEUE === 'true',
                    // Fedify >=2.3.0 enables an outbound delivery circuit
                    // breaker by default for queued outbox delivery. When a
                    // remote host's circuit opens, Fedify "holds" activities
                    // by re-enqueuing them with a delay. A queue with native
                    // retrial (e.g. gcloud-pubsub) relies on its own retries
                    // plus our per-inbox delivery backoff, and drops delayed
                    // messages, so the breaker's "retry later" would become a
                    // silent dropped delivery. Keep the breaker only for
                    // queues that let Fedify retry.
                    circuitBreaker:
                        queue && !queue.nativeRetrial ? undefined : false,
                    skipSignatureVerification:
                        process.env.SKIP_SIGNATURE_VERIFICATION === 'true' &&
                        isLocalEnvironment(process.env.NODE_ENV),
                    allowPrivateAddress: allowPrivateAddress(),
                    firstKnock: 'draft-cavage-http-signatures-12',
                });

                // Queues with native retrial report permanent failures through
                // the adapter. For the others, Fedify decides when to give up
                if (queue && !queue.nativeRetrial) {
                    fedify.setOutboxPermanentFailureHandler(
                        (_ctx, { inbox, error }) =>
                            deliveryFailures.recordForInbox(inbox, error),
                    );
                }

                return fedify;
            },
        ).singleton(),
    );

    container.register(
        'fedifyContextFactory',
        asClass(FedifyContextFactory).singleton(),
    );

    container.register(
        'storageAdapter',
        asFunction((logging: Logger) => {
            if (
                process.env.LOCAL_STORAGE_PATH &&
                process.env.LOCAL_STORAGE_HOSTING_URL
            ) {
                return new LocalStorageAdapter(
                    process.env.LOCAL_STORAGE_PATH,
                    new URL(process.env.LOCAL_STORAGE_HOSTING_URL),
                );
            }
            const bucketName = process.env.GCP_BUCKET_NAME || '';
            return new GCPStorageAdapter(
                bucketName,
                logging,
                process.env.GCP_STORAGE_EMULATOR_HOST ?? undefined,
                process.env.GCS_LOCAL_STORAGE_HOSTING_URL ?? undefined,
            );
        }).singleton(),
    );

    container.register(
        'hostDataContextLoader',
        asClass(HostDataContextLoader).singleton(),
    );

    container.register('imageProcessor', asClass(ImageProcessor).singleton());

    container.register(
        'imageStorageService',
        asClass(ImageStorageService).singleton(),
    );

    container.register(
        'accountRepository',
        asClass(KnexAccountRepository).singleton(),
    );
    container.register(
        'postRepository',
        asClass(KnexPostRepository).singleton(),
    );
    container.register(
        'userRepository',
        asClass(KnexUserRepository).singleton(),
    );
    container.register('accountService', asClass(AccountService).singleton());
    container.register(
        'accountMoveService',
        asClass(AccountMoveService).singleton(),
    );
    container.register('postService', asClass(PostService).singleton());
    container.register('userService', asClass(UserService).singleton());
    container.register(
        'ghostPostService',
        asClass(GhostPostService).singleton(),
    );
    container.register(
        'postInteractionCountsService',
        asClass(PostInteractionCountsService).singleton(),
    );
    container.register('nodeInfoService', asClass(NodeInfoService).singleton());
    container.register(
        'ghostService',
        asValue({
            getSiteSettings: getSiteSettings,
        }),
    );
    container.register('siteService', asClass(SiteService).singleton());
    container.register('feedService', asClass(FeedService).singleton());
    container.register('fediverseBridge', asClass(FediverseBridge).singleton());

    container.register(
        'followersService',
        asClass(FollowersService).singleton(),
    );
    container.register(
        'moderationService',
        asClass(ModerationService).singleton(),
    );
    container.register(
        'notificationService',
        asClass(NotificationService).singleton(),
    );
    container.register(
        'feedUpdateService',
        asClass(FeedUpdateService).singleton(),
    );
    container.register(
        'notificationEventService',
        asClass(NotificationEventService).singleton(),
    );
    container.register(
        'blueskyApiClient',
        asClass(BlueskyApiClient).singleton(),
    );
    container.register('bridgyFedClient', asClass(BridgyFedClient).singleton());
    container.register(
        'atprotoHandleResolver',
        asClass(AtprotoHandleResolver).singleton(),
    );
    container.register('blueskyService', asClass(BlueskyService).singleton());
    container.register(
        'blueskyEventService',
        asClass(BlueskyEventService).singleton(),
    );

    container.register('accountView', asClass(AccountView).singleton());
    container.register(
        'accountFollowsView',
        asClass(AccountFollowsView).singleton(),
    );
    container.register(
        'accountPostsView',
        asClass(AccountPostsView).singleton(),
    );
    container.register(
        'accountSearchView',
        asClass(AccountSearchView).singleton(),
    );
    container.register('blocksView', asClass(BlocksView).singleton());
    container.register('replyChainView', asClass(ReplyChainView).singleton());

    container.register('blockController', asClass(BlockController).singleton());
    container.register(
        'followController',
        asClass(FollowController).singleton(),
    );
    container.register('likeController', asClass(LikeController).singleton());

    container.register('createHandler', asClass(CreateHandler).singleton());
    container.register('deleteHandler', asClass(DeleteHandler).singleton());
    container.register('followHandler', asClass(FollowHandler).singleton());
    container.register('moveHandler', asClass(MoveHandler).singleton());
    container.register('updateHandler', asClass(UpdateHandler).singleton());
    container.register(
        'deleteDispatcher',
        asClass(DeleteDispatcher).singleton(),
    );

    container.register(
        'actorDispatcher',
        asFunction(actorDispatcher).singleton(),
    );

    container.register(
        'keypairDispatcher',
        asFunction(keypairDispatcher).singleton(),
    );

    container.register(
        'nodeInfoDispatcher',
        asClass(NodeInfoDispatcher).singleton(),
    );

    container.register(
        'acceptHandler',
        asFunction(createAcceptHandler).singleton(),
    );

    container.register(
        'announceHandler',
        asFunction(createAnnounceHandler).singleton(),
    );

    container.register(
        'outboxDispatcher',
        asFunction(createOutboxDispatcher).singleton(),
    );

    container.register(
        'outboxCounter',
        asFunction(createOutboxCounter).singleton(),
    );

    container.register(
        'likeHandler',
        asFunction(createLikeHandler).singleton(),
    );

    container.register(
        'undoHandler',
        asFunction(createUndoHandler).singleton(),
    );

    container.register(
        'followersDispatcher',
        asFunction(createFollowersDispatcher).singleton(),
    );

    container.register(
        'followersCounter',
        asFunction(createFollowersCounter).singleton(),
    );

    container.register(
        'followingDispatcher',
        asFunction(createFollowingDispatcher).singleton(),
    );

    container.register(
        'followingCounter',
        asFunction(createFollowingCounter).singleton(),
    );

    container.register(
        'siteController',
        asFunction(
            (siteService: SiteService, accountService: AccountService) => {
                let ghostProIpAddresses: string[] | undefined;

                if (process.env.GHOST_PRO_IP_ADDRESSES) {
                    ghostProIpAddresses =
                        process.env.GHOST_PRO_IP_ADDRESSES.split(',').map(
                            (ip) => ip.trim(),
                        );
                }

                return new SiteController(
                    siteService,
                    accountService,
                    ghostProIpAddresses,
                );
            },
        ).singleton(),
    );

    container.register(
        'webhookController',
        asClass(WebhookController).singleton(),
    );

    container.register(
        'webFingerController',
        asClass(WebFingerController).singleton(),
    );

    container.register(
        'atprotoDidController',
        asClass(AtprotoDidController).singleton(),
    );

    container.register(
        'searchController',
        asClass(SearchController).singleton(),
    );

    container.register(
        'replyChainController',
        asClass(ReplyChainController).singleton(),
    );

    container.register('feedController', asClass(FeedController).singleton());
    container.register('mediaController', asClass(MediaController).singleton());

    container.register(
        'notificationController',
        asClass(NotificationController).singleton(),
    );
    container.register(
        'preferencesController',
        asClass(PreferencesController).singleton(),
    );

    container.register(
        'clientConfigController',
        asClass(ClientConfigController).singleton(),
    );

    container.register(
        'accountController',
        asClass(AccountController).singleton(),
    );

    container.register('postController', asClass(PostController).singleton());

    container.register(
        'blueskyController',
        asClass(BlueskyController).singleton(),
    );

    container.register('exploreView', asClass(ExploreView).singleton());
    container.register(
        'exploreController',
        asClass(ExploreController).singleton(),
    );

    container.register(
        'recommendationsView',
        asClass(RecommendationsView).singleton(),
    );
    container.register(
        'recommendationsController',
        asClass(RecommendationsController).singleton(),
    );

    container.register('topicView', asClass(TopicView).singleton());
    container.register('topicController', asClass(TopicController).singleton());
}

/**
 * Load the message queue adapter selected by `MQ_ADAPTER` and register it as
 * `mqAdapter`. Must run before `queue`, `commandBus` or `fedify` is resolved
 */
export async function registerMessageQueueAdapter(container: AwilixContainer) {
    const deliveryFailures =
        container.resolve<DeliveryFailures>('deliveryFailures');

    const mqAdapter = await loadMessageQueueAdapter(
        process.env.MQ_ADAPTER || DEFAULT_MQ_ADAPTER,
        {
            logger: container.resolve<Logger>('logging'),
            reportError: (error) => Sentry.captureException(error),
            recordPermanentDeliveryFailure: (message, error) =>
                deliveryFailures.record(message, error),
        },
    );

    container.register('mqAdapter', asValue(mqAdapter));
}
