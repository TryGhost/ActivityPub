import path from 'node:path';
import { pathToFileURL } from 'node:url';

import type {
    MessageQueueAdapter,
    MessageQueueAdapterDependencies,
    MessageQueueAdapterFactory,
} from '@/mq/adapter';
import { createGCloudPubSubAdapter } from '@/mq/adapters/gcloud-pubsub/adapter';
import { createRedisAdapter } from '@/mq/adapters/redis/adapter';

export const DEFAULT_MQ_ADAPTER = 'gcloud-pubsub';

const builtInAdapters: Record<string, MessageQueueAdapterFactory> = {
    'gcloud-pubsub': createGCloudPubSubAdapter,
    redis: createRedisAdapter,
};

/**
 * Load a message queue adapter
 *
 * @param adapter Name of a built-in adapter, or a path to a module whose
 * default export is a `MessageQueueAdapterFactory`. Relative paths resolve
 * against the working directory
 * @param dependencies Dependencies passed to the adapter factory
 */
export async function loadMessageQueueAdapter(
    adapter: string,
    dependencies: MessageQueueAdapterDependencies,
): Promise<MessageQueueAdapter> {
    const factory = await resolveFactory(adapter);
    const instance = await factory(dependencies);
    const invalid = findInvalidMembers(instance);

    if (invalid.length > 0) {
        throw new Error(
            `Message queue adapter [${adapter}] is missing or has invalid: ${invalid.join(', ')}`,
        );
    }

    return instance;
}

async function resolveFactory(
    adapter: string,
): Promise<MessageQueueAdapterFactory> {
    const builtIn = builtInAdapters[adapter];

    if (builtIn) {
        return builtIn;
    }

    if (!isPath(adapter)) {
        throw new Error(
            `Unknown message queue adapter [${adapter}]. Built-in adapters: ${Object.keys(builtInAdapters).join(', ')}. Custom adapters are loaded from a path, e.g. ./adapters/my-adapter.js`,
        );
    }

    // The path comes from configuration, so it cannot be a static import
    const module = await import(pathToFileURL(path.resolve(adapter)).href);

    if (typeof module.default !== 'function') {
        throw new Error(
            `Message queue adapter [${adapter}] must have a factory function as its default export`,
        );
    }

    return module.default;
}

function isPath(adapter: string): boolean {
    return (
        path.isAbsolute(adapter) ||
        adapter.startsWith('./') ||
        adapter.startsWith('../')
    );
}

function findInvalidMembers(adapter: unknown): string[] {
    const candidate = (adapter ?? {}) as Record<string, unknown>;
    const queue = (candidate.queue ?? {}) as Record<string, unknown>;
    const invalid: string[] = [];

    if (typeof queue.enqueue !== 'function') {
        invalid.push('queue.enqueue()');
    }

    if (typeof queue.listen !== 'function') {
        invalid.push('queue.listen()');
    }

    if (typeof candidate.publishEvent !== 'function') {
        invalid.push('publishEvent()');
    }

    if (typeof candidate.listenEvents !== 'function') {
        invalid.push('listenEvents()');
    }

    if (!Array.isArray(candidate.routes)) {
        invalid.push('routes');

        return invalid;
    }

    // Array.from turns empty slots into undefined, which forEach and every skip
    const routes: Record<string, unknown>[] = Array.from(candidate.routes);

    routes.forEach((route, index) => {
        if (typeof route?.path !== 'string') {
            invalid.push(`routes[${index}].path`);
        }

        const middleware = route?.middleware;

        if (
            !Array.isArray(middleware) ||
            !Array.from(middleware).every((mw) => typeof mw === 'function')
        ) {
            invalid.push(`routes[${index}].middleware`);
        }

        if (typeof route?.handler !== 'function') {
            invalid.push(`routes[${index}].handler`);
        }
    });

    return invalid;
}
