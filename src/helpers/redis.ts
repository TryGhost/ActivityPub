import type { Logger } from '@logtape/logtape';
import Redis, { type Cluster } from 'ioredis';

type RedisMode = 'cluster' | 'standalone';

function getRedisMode(): RedisMode {
    const mode = process.env.REDIS_MODE || 'cluster';

    if (mode !== 'cluster' && mode !== 'standalone') {
        throw new Error(
            `Invalid REDIS_MODE "${mode}". Expected "cluster" or "standalone".`,
        );
    }

    return mode;
}

function getRedisPort(): number {
    const rawPort = process.env.REDIS_PORT;

    if (!rawPort) {
        return 6379;
    }

    const port = Number(rawPort);

    if (!Number.isInteger(port) || port < 1 || port > 65535) {
        throw new Error(
            `Invalid REDIS_PORT "${rawPort}". Expected a port number between 1 and 65535.`,
        );
    }

    return port;
}

/**
 * Create a Redis connection from the `REDIS_*` environment variables, for
 * Fedify's KvStore and the `redis` message queue adapter.
 *
 * Defaults to a Redis Cluster connection (the historical behaviour). Set
 * `REDIS_MODE=standalone` to connect to a single-node Redis server, e.g. a
 * plain `redis:alpine` container.
 */
export function createRedisConnection(logging: Logger): Redis | Cluster {
    const mode = getRedisMode();

    const host = process.env.REDIS_HOST || 'localhost';
    const port = getRedisPort();
    const tls = process.env.REDIS_TLS_CERT
        ? { ca: process.env.REDIS_TLS_CERT }
        : undefined;

    const retryStrategy = (times: number) => {
        const delay = Math.min(times * 50, 2000);
        logging.warn(
            `Redis connection retry attempt ${times}, delay ${delay}ms`,
        );
        return delay;
    };

    if (mode === 'standalone') {
        logging.info('Connecting to Redis in standalone mode');

        return new Redis({
            host,
            port,
            retryStrategy,
            enableOfflineQueue: true,
            maxRetriesPerRequest: 3,
            enableReadyCheck: true,
            tls,
        });
    }

    logging.info('Connecting to Redis in cluster mode');

    return new Redis.Cluster([{ host, port }], {
        clusterRetryStrategy: retryStrategy,
        enableOfflineQueue: true,
        redisOptions: {
            maxRetriesPerRequest: 3,
            enableReadyCheck: true,
            tls,
        },
    });
}
