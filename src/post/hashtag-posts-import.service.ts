import type { KvKey } from '@fedify/fedify';
import {
    type Actor,
    Announce,
    CollectionPage,
    isActor,
    lookupObject,
    Undo,
} from '@fedify/vocab';
import type { DocumentLoader } from '@fedify/vocab-runtime';
import type { Logger } from '@logtape/logtape';

import type { FedifyContextFactory } from '@/activitypub/fedify-context.factory';
import { getError, isError } from '@/core/result';
import type { PubSubEvents } from '@/events/pubsub';
import type { KnexKvStore } from '@/knex.kvstore';
import { getHashtagServiceHandle } from '@/post/hashtag';
import { HashtagPostsImportRequestedEvent } from '@/post/hashtag-posts-import-requested.event';
import type { PostService } from '@/post/post.service';

/**
 * Imports recent posts for a hashtag from a global hashtag service like
 * tags.pub, so that a hashtag's feed also shows posts that haven't reached
 * this server
 *
 * The service has one account per hashtag (`@ghost@tags.pub` for `#ghost`),
 * which boosts public posts with that hashtag. Its outbox lists those boosts,
 * newest first. The boosted posts are stored like any other remote post, and
 * so listed under their hashtags.
 */
export class HashtagPostsImportService {
    /**
     * How long to wait before importing a hashtag's posts again
     */
    private readonly importInterval = Temporal.Duration.from({ minutes: 15 });

    /**
     * Maximum number of posts to import at once. Every post takes a few
     * requests (boost, post and author), so this is kept small
     */
    private readonly importLimit = 10;

    /**
     * Maximum number of outbox pages to look through for posts. The first
     * page is the newest, and can hold only a few items
     */
    private readonly pageLimit = 2;

    /**
     * Maximum number of imports started across all sites and containers in
     * one `globalImportWindow`, so that looping over hashtags can't make
     * the whole fleet flood the hashtag service
     */
    private readonly globalImportLimit = 20;

    /**
     * Length of the windows `globalImportLimit` is counted in. The windows
     * are fixed, so up to twice the limit can run around a boundary
     */
    private readonly globalImportWindow = Temporal.Duration.from({
        minutes: 10,
    });

    constructor(
        private readonly hashtagServiceDomain: string | null,
        private readonly postService: PostService,
        private readonly fedifyContextFactory: FedifyContextFactory,
        private readonly kv: Pick<
            KnexKvStore,
            'setIfAbsent' | 'increment' | 'delete'
        >,
        private readonly logging: Logger,
        private readonly commandBus: PubSubEvents,
    ) {}

    init() {
        this.commandBus.on(
            HashtagPostsImportRequestedEvent.getName(),
            async (event: HashtagPostsImportRequestedEvent) =>
                await this.import(event.getHashtag()),
        );
    }

    /**
     * Request an import of recent posts for the hashtag, if a hashtag service
     * is configured
     *
     * @param host Host of the site requesting the import
     * @param hashtag Normalized hashtag name, without a leading `#`
     */
    async requestImport(host: string, hashtag: string) {
        if (this.hashtagServiceDomain === null) {
            return;
        }

        await this.commandBus.emitAsync(
            HashtagPostsImportRequestedEvent.getName(),
            new HashtagPostsImportRequestedEvent(hashtag),
            host,
        );
    }

    /**
     * Import recent posts for the hashtag, unless they were imported in the
     * last `importInterval` or the server-wide `globalImportLimit` is used up
     *
     * @param hashtag Normalized hashtag name, without a leading `#`
     */
    async import(hashtag: string) {
        if (this.hashtagServiceDomain === null) {
            return;
        }

        const handle = getHashtagServiceHandle(
            hashtag,
            this.hashtagServiceDomain,
        );

        if (handle === null) {
            return;
        }

        const importedKey: KvKey = ['hashtag-posts-imported', hashtag];

        // Claim the import before it runs, so that requests made meanwhile
        // don't import the same posts again. Setting the key only if it is
        // absent is atomic, so exactly one of concurrent requests wins
        const claimed = await this.kv.setIfAbsent(importedKey, true, {
            ttl: this.importInterval,
        });

        if (!claimed) {
            return;
        }

        if (!(await this.claimGlobalImport())) {
            // Release the claim, so that a later request can import the
            // hashtag once the window has passed
            await this.kv.delete(importedKey);
            this.logging.info(
                'Skipped importing posts for hashtag {hashtag}, the server-wide import limit is reached',
                { hashtag },
            );

            return;
        }

        const { documentLoader } = this.fedifyContextFactory.getFedifyContext();

        try {
            // The service's content is public, so it's fetched unsigned
            const actor = await lookupObject(handle, { documentLoader });

            if (!isActor(actor)) {
                this.logging.info(
                    'No account found for hashtag {hashtag} at {handle}',
                    { hashtag, handle },
                );

                return;
            }

            const postApIds = await this.getBoostedPostApIds(
                actor,
                documentLoader,
            );

            for (const postApId of postApIds) {
                let importError: unknown = null;

                // A post that can't be imported, e.g. because its author
                // can't be fetched, doesn't stop the others
                try {
                    const result = await this.postService.getByApId(postApId);

                    if (isError(result)) {
                        importError = getError(result);
                    }
                } catch (error) {
                    importError = error;
                }

                if (importError !== null) {
                    this.logging.info(
                        'Could not import post {postApId} for hashtag {hashtag}: {error}',
                        {
                            postApId: postApId.href,
                            hashtag,
                            error: importError,
                        },
                    );
                }
            }
        } catch (error) {
            this.logging.error(
                'Error importing posts for hashtag {hashtag} from {handle}: {error}',
                { hashtag, handle, error },
            );
        }
    }

    /**
     * Take one of the `globalImportLimit` imports allowed in the current
     * `globalImportWindow`. The count lives in the shared kv store, so all
     * sites and containers draw from the same budget
     *
     * @returns Whether an import is allowed
     */
    private async claimGlobalImport(): Promise<boolean> {
        const windowMs = this.globalImportWindow.total('milliseconds');
        const count = await this.kv.increment(
            [
                'hashtag-posts-import-window',
                String(Math.floor(Date.now() / windowMs)),
            ],
            { ttl: this.globalImportWindow },
        );

        return count <= this.globalImportLimit;
    }

    /**
     * Get the posts most recently boosted by the hashtag's account, newest
     * first
     */
    private async getBoostedPostApIds(
        actor: Actor,
        documentLoader: DocumentLoader,
    ): Promise<URL[]> {
        const postApIds: URL[] = [];

        // Boosts the service took back, e.g. because the post's author opted
        // out. The outbox is newest first, so the undo comes before the boost
        const undoneBoostIds = new Set<string>();

        const outbox = await actor.getOutbox({ documentLoader });
        // Some services (including tags.pub) put items directly in the
        // outbox rather than exposing a separate first page.
        let page = (await outbox?.getFirst({ documentLoader })) ?? outbox;

        for (let pages = 1; page; pages++) {
            for await (const item of page.getItems({ documentLoader })) {
                if (item instanceof Undo && item.objectId) {
                    undoneBoostIds.add(item.objectId.href);
                    continue;
                }

                if (
                    !(item instanceof Announce) ||
                    !item.objectId ||
                    (item.id && undoneBoostIds.has(item.id.href))
                ) {
                    continue;
                }

                postApIds.push(item.objectId);

                if (postApIds.length >= this.importLimit) {
                    return postApIds;
                }
            }

            if (pages >= this.pageLimit || !(page instanceof CollectionPage)) {
                break;
            }

            // Keep the boosts already collected when a later page can't be
            // fetched, so one transient failure doesn't drop the whole import
            try {
                page = await page.getNext({ documentLoader });
            } catch (error) {
                this.logging.info(
                    'Could not fetch page {page} of the outbox of {actor}: {error}',
                    { page: pages + 1, actor: actor.id?.href, error },
                );

                break;
            }
        }

        return postApIds;
    }
}
