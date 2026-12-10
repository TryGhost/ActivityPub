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

    private serializeValue(value: unknown): string {
        // get() unwraps booleans stored this way
        return JSON.stringify(
            typeof value === 'boolean' ? { '@@BOOLEAN@@': value } : value,
        );
    }

    async get(key: KvKey) {
        const keyInfo = getKeyInfo(key);
        this.logging.debug(`KnexKvStore: Get key ${key}`, keyInfo);
        const query = {
            key: this.keyToString(key),
        };
        const row = await this.knex(this.table).where(query).first();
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
            await this.knex(this.table)
                .where(query)
                .where('expires', '<=', now)
                .del();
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
        const query = {
            key: this.keyToString(key),
        };
        const values = {
            value: this.serializeValue(value),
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
            .merge(['value', 'expires']);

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
        await this.knex(this.table)
            .where({
                key: this.keyToString(key),
            })
            .del();
    }

    /**
     * Set the key only if it is absent, in one atomic step, so that of many
     * concurrent callers exactly one wins. An expired entry counts as absent.
     * This is not part of Fedify's `KvStore`: Fedify reads a store with a
     * `cas` method as a hint to change how it stores its own state.
     *
     * @returns Whether the value was set
     */
    async setIfAbsent(
        key: KvKey,
        value: unknown,
        options?: KvStoreSetOptions,
    ): Promise<boolean> {
        this.logging.debug(
            `KnexKvStore: Set key if absent ${key}`,
            getKeyInfo(key),
        );
        const keyString = this.keyToString(key);

        // Only delete if still expired, so a concurrent claim that
        // refreshed the row is left alone
        await this.knex(this.table)
            .where({ key: keyString })
            .where('expires', '<=', new Date())
            .del();

        try {
            await this.knex(this.table).insert({
                key: keyString,
                value: this.serializeValue(value),
                expires: options?.ttl
                    ? new Date(Date.now() + options.ttl.total('milliseconds'))
                    : null,
            });
        } catch (error) {
            if (
                error instanceof Error &&
                'code' in error &&
                error.code === 'ER_DUP_ENTRY'
            ) {
                return false;
            }

            throw error;
        }

        return true;
    }

    /**
     * Add one to the number stored at the key, in one atomic step, and
     * return the new number. A missing or expired entry starts again at 1
     * and gets the expiry from `options`; the expiry of a live entry is
     * kept. Not part of Fedify's `KvStore`, see `setIfAbsent`.
     */
    async increment(key: KvKey, options?: KvStoreSetOptions): Promise<number> {
        this.logging.debug(
            `KnexKvStore: Increment key ${key}`,
            getKeyInfo(key),
        );
        const keyString = this.keyToString(key);
        const now = new Date();
        const expires = options?.ttl
            ? new Date(now.getTime() + options.ttl.total('milliseconds'))
            : null;

        // The upsert locks the row until the transaction ends, so the read
        // that follows sees this call's count and no other
        return await this.knex.transaction(async (transaction) => {
            await transaction.raw(
                `INSERT INTO ?? (\`key\`, \`value\`, \`expires\`)
                VALUES (?, CAST(1 AS JSON), ?)
                ON DUPLICATE KEY UPDATE
                    \`value\` = IF(
                        \`expires\` IS NOT NULL AND \`expires\` <= ?,
                        CAST(1 AS JSON),
                        CAST(CAST(\`value\` AS UNSIGNED) + 1 AS JSON)
                    ),
                    \`expires\` = IF(
                        \`expires\` IS NOT NULL AND \`expires\` <= ?,
                        ?,
                        \`expires\`
                    )`,
                [this.table, keyString, expires, now, now, expires],
            );

            const row = await transaction(this.table)
                .where({ key: keyString })
                .first('value');

            return Number(row.value);
        });
    }

    // Required by KvStore in Fedify v2 but unused for our config: the only
    // runtime caller in v2.2.5 is FedifySpanExporter (@fedify/fedify/otel),
    // which we do not import.
    list(_prefix?: KvKey): AsyncIterable<KvStoreListEntry> {
        throw new Error('KnexKvStore.list() is not implemented');
    }
}
