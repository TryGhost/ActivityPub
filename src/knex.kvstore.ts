import type {
    KvKey,
    KvStore,
    KvStoreListEntry,
    KvStoreSetOptions,
} from '@fedify/fedify';
import type { Logger } from '@logtape/logtape';
import type Knex from 'knex';

function getKeyInfo(key: KvKey) {
    const isFedifyKey = key[0] === '_fedify';
    return {
        key,
        isFedifyKey,
        keyType: isFedifyKey ? key[1] : key[0],
    };
}

export class KnexKvStore implements KvStore {
    private writesSinceLastCleanup = 0;

    private constructor(
        private readonly knex: Knex.Knex,
        private readonly table: string,
        private readonly logging: Logger,
        private readonly cleanupInterval: number,
    ) {}

    static create(
        knex: Knex.Knex,
        table: string,
        logging: Logger,
        cleanupInterval: number = 100,
    ) {
        return new KnexKvStore(knex, table, logging, cleanupInterval);
    }

    private keyToString(key: KvKey): string {
        return JSON.stringify(key);
    }

    // The key column's collation ignores case and accents, so the plain
    // comparison finds the row through the index and the binary one makes
    // the match exact
    private whereKey(key: KvKey) {
        const keyString = this.keyToString(key);

        return this.knex(this.table)
            .where({ key: keyString })
            .whereRaw('?? = CAST(? AS BINARY)', ['key', keyString]);
    }

    async get(key: KvKey) {
        const keyInfo = getKeyInfo(key);
        this.logging.debug(`KnexKvStore: Get key ${key}`, keyInfo);
        const row = await this.whereKey(key).first();
        // Fedify distinguishes a missing key (undefined) from a stored null:
        // its KvKeyCache treats null as a cached "key is unavailable" marker
        // and skips fetching the key entirely, so returning null for missing
        // keys breaks HTTP signature verification for never-seen senders.
        if (!row) {
            return undefined;
        }
        const now = new Date();
        if (row.expires !== null && row.expires <= now) {
            this.logging.debug(
                `KnexKvStore: Deleting expired key ${key}`,
                keyInfo,
            );
            // Only delete if still expired - a concurrent set() may have
            // refreshed the row between our read and this delete
            await this.whereKey(key).where('expires', '<=', now).del();
            return undefined;
        }
        if (row.value === null) {
            return null;
        }
        if (Object.hasOwn(row.value, '@@BOOLEAN@@')) {
            return row.value['@@BOOLEAN@@'];
        }
        return row.value;
    }

    async set(key: KvKey, value: unknown, options?: KvStoreSetOptions) {
        this.logging.debug(`KnexKvStore: Set key ${key}`, getKeyInfo(key));
        let valueToStore = value;

        if (typeof valueToStore === 'boolean') {
            valueToStore = {
                '@@BOOLEAN@@': valueToStore,
            };
        }
        const query = {
            key: this.keyToString(key),
        };
        const values = {
            value: JSON.stringify(valueToStore),
            expires: options?.ttl
                ? new Date(Date.now() + options.ttl.total('milliseconds'))
                : null,
        };
        await this.knex(this.table)
            .insert({
                ...query,
                ...values,
            })
            .onConflict('key')
            // A row stored under another spelling of the key keeps its value
            .merge({
                value: this.knex.raw(
                    'IF(?? = CAST(VALUES(??) AS BINARY), VALUES(??), ??)',
                    ['key', 'key', 'value', 'value'],
                ),
                expires: this.knex.raw(
                    'IF(?? = CAST(VALUES(??) AS BINARY), VALUES(??), ??)',
                    ['key', 'key', 'expires', 'expires'],
                ),
            });

        this.writesSinceLastCleanup++;

        if (this.writesSinceLastCleanup >= this.cleanupInterval) {
            this.writesSinceLastCleanup = 0;
            this.logging.debug('KnexKvStore: Running expired row cleanup');

            await this.knex.raw(
                `DELETE FROM ?? WHERE expires IS NOT NULL AND expires <= ? LIMIT 100`,
                [this.table, new Date()],
            );
        }
    }

    async delete(key: KvKey) {
        this.logging.debug(`KnexKvStore: Delete key ${key}`, getKeyInfo(key));
        await this.whereKey(key).del();
    }

    // Required by KvStore in Fedify v2 but unused for our config: the only
    // runtime caller in v2.2.5 is FedifySpanExporter (@fedify/fedify/otel),
    // which we do not import.
    list(_prefix?: KvKey): AsyncIterable<KvStoreListEntry> {
        throw new Error('KnexKvStore.list() is not implemented');
    }
}
