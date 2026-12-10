import { beforeAll, describe, expect, it } from 'vitest';

import { getLogger } from '@logtape/logtape';
import type { Knex } from 'knex';

import { KnexKvStore } from '@/knex.kvstore';
import { createTestDb } from '@/test/db';

describe('KnexKvStore', () => {
    let client: Knex;
    const logger = getLogger(['test', 'knex-kvstore']);

    beforeAll(async () => {
        client = await createTestDb();
    });
    it('Implements a basic KvStore', async () => {
        const table = 'key_value';
        const store = KnexKvStore.create(client, table, logger);

        // checkReadingUnsetKey
        // Fedify's KvStore contract requires undefined (not null) for missing
        // keys - null means a stored negative entry (see checkNullValue)
        {
            const actual = await store.get(['unsetkey']);
            expect(actual).toBeUndefined();
        }

        // checkReadingSetKey
        {
            await store.set(['setkey'], { hello: 'world' });
            const actual = await store.get(['setkey']);
            const expected = { hello: 'world' };
            expect(actual).toEqual(expected);
        }

        // checkUpdatingKey
        {
            await store.set(['updated'], { initial: 'value' });
            await store.set(['updated'], { updated: 'value' });
            const actual = await store.get(['updated']);
            const expected = { updated: 'value' };
            expect(actual).toEqual(expected);
        }

        // checkDeletingKey
        {
            await store.set(['deleted'], { initial: 'value' });
            await store.delete(['deleted']);
            const actual = await store.get(['deleted']);
            expect(actual).toBeUndefined();
        }

        // checkNullValue - Fedify's KvKeyCache stores null to mark a key
        // lookup as failed, and must read it back as null (not undefined)
        {
            await store.set(['nullvalue'], null);
            const actual = await store.get(['nullvalue']);
            expect(actual).toBeNull();
        }
    });

    it('Can store boolean values', async () => {
        const table = 'key_value';
        const store = KnexKvStore.create(client, table, logger);

        // checkTrue
        {
            await store.set(['boolean_true'], true);
            const actual = await store.get(['boolean_true']);
            const expected = true;
            expect(actual).toEqual(expected);
        }

        // checkFalse
        {
            await store.set(['boolean_false'], false);
            const actual = await store.get(['boolean_false']);
            const expected = false;
            expect(actual).toEqual(expected);
        }
    });

    it('Can handle concurrent calls', async () => {
        const table = 'key_value';
        const store = KnexKvStore.create(client, table, logger);

        const calls = [
            store.set(['concurrent'], true),
            store.set(['concurrent'], true),
            store.set(['concurrent'], true),
            store.set(['concurrent'], true),
            store.set(['concurrent'], true),
            store.set(['concurrent'], true),
            store.set(['concurrent'], true),
            store.set(['concurrent'], true),
            store.set(['concurrent'], true),
        ];

        await Promise.all(calls);
    });

    it('Can handle storing ttl', async () => {
        const table = 'key_value';
        const store = KnexKvStore.create(client, table, logger);

        await store.set(['will-expire'], 'hello', {
            ttl: Temporal.Duration.from({ days: 1 }),
        });

        const row = await client('key_value')
            .where({
                key: JSON.stringify(['will-expire']),
            })
            .first();

        expect(row.expires).not.toBeNull();
        expect(row.expires).toBeInstanceOf(Date);

        const now = new Date();
        const diff = row.expires.getTime() - now.getTime();

        const differenceFromOneDay = Math.abs(diff - 1000 * 60 * 60 * 24);

        expect(differenceFromOneDay).toBeLessThan(1000);
    });

    it('Does not return expired entries', async () => {
        const table = 'key_value';
        const store = KnexKvStore.create(client, table, logger);

        await client(table)
            .insert({
                key: JSON.stringify(['expired-key']),
                value: JSON.stringify({ stale: 'data' }),
                expires: new Date(Date.now() - 1000),
            })
            .onConflict('key')
            .merge(['value', 'expires']);

        const result = await store.get(['expired-key']);

        expect(result).toBeUndefined();
    });

    it('Deletes expired entries from the database on read', async () => {
        const table = 'key_value';
        const store = KnexKvStore.create(client, table, logger);

        const keyString = JSON.stringify(['expired-key-cleanup']);
        await client(table)
            .insert({
                key: keyString,
                value: JSON.stringify({ stale: 'data' }),
                expires: new Date(Date.now() - 1000),
            })
            .onConflict('key')
            .merge(['value', 'expires']);

        await store.get(['expired-key-cleanup']);

        const row = await client(table).where({ key: keyString }).first();

        expect(row).toBeUndefined();
    });

    it('Returns entries with a future expiry', async () => {
        const table = 'key_value';
        const store = KnexKvStore.create(client, table, logger);

        await store.set(
            ['future-expiry'],
            { fresh: 'data' },
            {
                ttl: Temporal.Duration.from({ hours: 1 }),
            },
        );

        const result = await store.get(['future-expiry']);

        expect(result).toEqual({ fresh: 'data' });
    });

    it('Returns entries with no expiry', async () => {
        const table = 'key_value';
        const store = KnexKvStore.create(client, table, logger);

        await store.set(['no-expiry'], { persistent: 'data' });

        const result = await store.get(['no-expiry']);

        expect(result).toEqual({ persistent: 'data' });
    });

    it('Cleans up expired rows on set() after cleanup interval is reached', async () => {
        const table = 'key_value';

        // Cleanup every 3 set() calls
        const store = KnexKvStore.create(client, table, logger, 3);

        // Insert expired rows directly
        const expiredKeys = ['cleanup-a', 'cleanup-b', 'cleanup-c'];
        for (const k of expiredKeys) {
            await client(table)
                .insert({
                    key: JSON.stringify([k]),
                    value: JSON.stringify({ stale: 'data' }),
                    expires: new Date(Date.now() - 1000),
                })
                .onConflict('key')
                .merge(['value', 'expires']);
        }

        // Insert a non-expired row that should survive cleanup
        const nonExpiredKey = JSON.stringify(['cleanup-survivor']);
        await client(table)
            .insert({
                key: nonExpiredKey,
                value: JSON.stringify({ fresh: 'data' }),
                expires: new Date(Date.now() + 60000),
            })
            .onConflict('key')
            .merge(['value', 'expires']);

        // First two set() calls should not trigger cleanup
        await store.set(['trigger-1'], 'value');
        await store.set(['trigger-2'], 'value');

        const remainingBeforeCleanup = await client(table).whereIn(
            'key',
            expiredKeys.map((k) => JSON.stringify([k])),
        );
        expect(remainingBeforeCleanup).toHaveLength(3);

        // Third set() call triggers cleanup
        await store.set(['trigger-3'], 'value');

        const remainingAfterCleanup = await client(table).whereIn(
            'key',
            expiredKeys.map((k) => JSON.stringify([k])),
        );

        expect(remainingAfterCleanup).toHaveLength(0);

        // Non-expired row should still exist
        const survivor = await client(table)
            .where({ key: nonExpiredKey })
            .first();

        expect(survivor).toBeDefined();
    });

    it('Lets exactly one of many concurrent setIfAbsent() calls claim a key', async () => {
        const store = KnexKvStore.create(client, 'key_value', logger);

        const results = await Promise.all(
            Array.from({ length: 10 }, () =>
                store.setIfAbsent(['claim-concurrent'], true),
            ),
        );

        expect(results.filter(Boolean)).toHaveLength(1);
        expect(await store.get(['claim-concurrent'])).toBe(true);
    });

    it('Does not overwrite a live key with setIfAbsent()', async () => {
        const store = KnexKvStore.create(client, 'key_value', logger);

        await store.set(['claim-taken'], 'first', {
            ttl: Temporal.Duration.from({ hours: 1 }),
        });

        const claimed = await store.setIfAbsent(['claim-taken'], 'second');

        expect(claimed).toBe(false);
        expect(await store.get(['claim-taken'])).toBe('first');
    });

    it('Overwrites an expired key with setIfAbsent()', async () => {
        const store = KnexKvStore.create(client, 'key_value', logger);

        await client('key_value').insert({
            key: JSON.stringify(['claim-expired']),
            value: JSON.stringify('stale'),
            expires: new Date(Date.now() - 1000),
        });

        const claimed = await store.setIfAbsent(['claim-expired'], 'fresh', {
            ttl: Temporal.Duration.from({ hours: 1 }),
        });

        expect(claimed).toBe(true);
        expect(await store.get(['claim-expired'])).toBe('fresh');
    });

    it('Sets the expiry of a key claimed with setIfAbsent()', async () => {
        const store = KnexKvStore.create(client, 'key_value', logger);

        await store.setIfAbsent(['claim-ttl'], true, {
            ttl: Temporal.Duration.from({ days: 1 }),
        });

        const row = await client('key_value')
            .where({ key: JSON.stringify(['claim-ttl']) })
            .first();

        const differenceFromOneDay = Math.abs(
            row.expires.getTime() - Date.now() - 1000 * 60 * 60 * 24,
        );

        expect(differenceFromOneDay).toBeLessThan(1000);
    });

    it('Counts up with increment()', async () => {
        const store = KnexKvStore.create(client, 'key_value', logger);

        expect(await store.increment(['counter-basic'])).toBe(1);
        expect(await store.increment(['counter-basic'])).toBe(2);
        expect(await store.increment(['counter-basic'])).toBe(3);
        expect(await store.get(['counter-basic'])).toBe(3);
    });

    it('Gives every concurrent increment() call its own count', async () => {
        const store = KnexKvStore.create(client, 'key_value', logger);

        const counts = await Promise.all(
            Array.from({ length: 10 }, () =>
                store.increment(['counter-concurrent']),
            ),
        );

        expect([...counts].sort((a, b) => a - b)).toEqual([
            1, 2, 3, 4, 5, 6, 7, 8, 9, 10,
        ]);
    });

    it('Sets the expiry on the first increment() and keeps it after', async () => {
        const store = KnexKvStore.create(client, 'key_value', logger);
        const where = { key: JSON.stringify(['counter-ttl']) };

        await store.increment(['counter-ttl'], {
            ttl: Temporal.Duration.from({ hours: 1 }),
        });
        const first = await client('key_value').where(where).first();

        await store.increment(['counter-ttl'], {
            ttl: Temporal.Duration.from({ days: 1 }),
        });
        const second = await client('key_value').where(where).first();

        const differenceFromOneHour = Math.abs(
            first.expires.getTime() - Date.now() - 1000 * 60 * 60,
        );

        expect(differenceFromOneHour).toBeLessThan(1000);
        expect(second.expires).toEqual(first.expires);
    });

    it('Starts again at 1 with increment() once the entry has expired', async () => {
        const store = KnexKvStore.create(client, 'key_value', logger);

        await client('key_value').insert({
            key: JSON.stringify(['counter-expired']),
            value: JSON.stringify(7),
            expires: new Date(Date.now() - 1000),
        });

        const count = await store.increment(['counter-expired'], {
            ttl: Temporal.Duration.from({ hours: 1 }),
        });

        const row = await client('key_value')
            .where({ key: JSON.stringify(['counter-expired']) })
            .first();

        expect(count).toBe(1);
        expect(row.expires.getTime()).toBeGreaterThan(Date.now());
    });

    it('Does not offer a cas() method, which would change how Fedify stores its state', () => {
        const store = KnexKvStore.create(client, 'key_value', logger);

        expect('cas' in store).toBe(false);
    });
});
