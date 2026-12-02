import { beforeAll, beforeEach, describe, expect, it } from 'vitest';

import type { Knex } from 'knex';

import type { Account } from '@/account/account.entity';
import { QuotedPostView } from '@/http/api/views/quoted-post.view';
import { createTestDb } from '@/test/db';
import { createFixtureManager, type FixtureManager } from '@/test/fixtures';

describe('QuotedPostView', () => {
    let db: Knex;
    let fixtureManager: FixtureManager;
    let view: QuotedPostView;
    let viewer: Account;
    let author: Account;

    beforeAll(async () => {
        db = await createTestDb();
        fixtureManager = createFixtureManager(db);
        view = new QuotedPostView(db);
    });

    beforeEach(async () => {
        await fixtureManager.reset();
        [viewer] = await fixtureManager.createInternalAccount();
        author = await fixtureManager.createExternalAccount(
            'https://quoted.example/',
        );
    });

    it('returns each quoted post once, keyed by post ID', async () => {
        const quoted = await fixtureManager.createPost(author);
        if (quoted.id === null) throw new Error('Post was not saved');

        const result = await view.getByIds(
            [quoted.id, null, quoted.id],
            viewer.id,
        );

        expect(result.size).toBe(1);
        const dto = result.get(quoted.id);
        expect(dto?.id).toBe(quoted.apId.href);
        expect(dto?.content).toBe(quoted.content);
        expect(dto?.author.id).toBe(author.id.toString());
        expect(dto?.author.followedByMe).toBe(false);
    });

    it('sets followedByMe when the viewer follows the quoted author', async () => {
        const quoted = await fixtureManager.createPost(author);
        if (quoted.id === null) throw new Error('Post was not saved');
        await fixtureManager.createFollow(viewer, author);

        const result = await view.getByIds([quoted.id], viewer.id);

        expect(result.get(quoted.id)?.author.followedByMe).toBe(true);
    });

    it('leaves out deleted posts', async () => {
        const quoted = await fixtureManager.createPost(author);
        if (quoted.id === null) throw new Error('Post was not saved');
        await db('posts')
            .where('id', quoted.id)
            .update({ deleted_at: new Date() });

        const result = await view.getByIds([quoted.id], viewer.id);

        expect(result.has(quoted.id)).toBe(false);
    });

    it('leaves out posts by accounts the viewer blocked', async () => {
        const quoted = await fixtureManager.createPost(author);
        if (quoted.id === null) throw new Error('Post was not saved');
        await fixtureManager.createBlock(viewer, author);

        const result = await view.getByIds([quoted.id], viewer.id);

        expect(result.has(quoted.id)).toBe(false);
    });

    it('leaves out posts from domains the viewer blocked', async () => {
        const quoted = await fixtureManager.createPost(author);
        if (quoted.id === null) throw new Error('Post was not saved');
        await fixtureManager.createDomainBlock(
            viewer,
            new URL('https://quoted.example'),
        );

        const result = await view.getByIds([quoted.id], viewer.id);

        expect(result.has(quoted.id)).toBe(false);
    });

    it('does not apply one viewer blocks to another viewer', async () => {
        const quoted = await fixtureManager.createPost(author);
        if (quoted.id === null) throw new Error('Post was not saved');
        const [otherViewer] = await fixtureManager.createInternalAccount();
        await fixtureManager.createBlock(otherViewer, author);

        const result = await view.getByIds([quoted.id], viewer.id);

        expect(result.has(quoted.id)).toBe(true);
    });
});
