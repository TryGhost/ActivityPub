import { beforeAll, beforeEach, describe, expect, it } from 'vitest';

import type { Knex } from 'knex';

import { AsyncEvents } from '@/core/events';
import { KnexRelaySharingRepository } from '@/integration/relay-sharing.repository.knex';
import { createTestDb } from '@/test/db';
import { createFixtureManager, type FixtureManager } from '@/test/fixtures';

describe('KnexRelaySharingRepository', () => {
    let db: Knex;
    let fixtureManager: FixtureManager;
    let repository: KnexRelaySharingRepository;

    beforeAll(async () => {
        db = await createTestDb();
        fixtureManager = createFixtureManager(db, new AsyncEvents());
        repository = new KnexRelaySharingRepository(db);
    });

    beforeEach(async () => {
        await fixtureManager.reset();
    });

    it('turns relay sharing on and off per account', async () => {
        const [[account], [otherAccount]] = await Promise.all([
            fixtureManager.createInternalAccount(),
            fixtureManager.createInternalAccount(),
        ]);

        expect(await repository.isEnabled(account.id)).toBe(false);

        await repository.enable(account.id);
        await repository.enable(account.id);
        await repository.enable(otherAccount.id);

        expect(await repository.isEnabled(account.id)).toBe(true);

        await repository.disable(account.id);

        expect(await repository.isEnabled(account.id)).toBe(false);
        expect(await repository.isEnabled(otherAccount.id)).toBe(true);
    });

    it('keeps posts recorded as shared after turning relay sharing off', async () => {
        const [account] = await fixtureManager.createInternalAccount();
        const [post, otherPost] = await Promise.all([
            fixtureManager.createPost(account),
            fixtureManager.createPost(account),
        ]);

        await repository.enable(account.id);
        await repository.addSharedPost(post.id as number);
        await repository.addSharedPost(post.id as number);
        await repository.disable(account.id);

        expect(await repository.isPostShared(post.id as number)).toBe(true);
        expect(await repository.isPostShared(otherPost.id as number)).toBe(
            false,
        );
    });
});
