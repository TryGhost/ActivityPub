import { beforeAll, beforeEach, describe, expect, it } from 'vitest';

import type { Logger } from '@logtape/logtape';
import type { Knex } from 'knex';

import type { Account } from '@/account/account.entity';
import { AsyncEvents } from '@/core/events';
import { HashtagSearchView } from '@/http/api/views/hashtag.search.view';
import { KnexPostRepository } from '@/post/post.repository.knex';
import { createTestDb } from '@/test/db';
import { createFixtureManager, type FixtureManager } from '@/test/fixtures';

describe('HashtagSearchView', () => {
    let db: Knex;
    let fixtureManager: FixtureManager;
    let hashtagSearchView: HashtagSearchView;
    let postRepository: KnexPostRepository;

    beforeAll(async () => {
        db = await createTestDb();
        fixtureManager = createFixtureManager(db);
        postRepository = new KnexPostRepository(
            db,
            new AsyncEvents(),
            {} as Logger,
        );
    });

    const createPostWithHashtags = (account: Account, hashtags: string[]) =>
        fixtureManager.createPost(account, { hashtags });

    beforeEach(async () => {
        await fixtureManager.reset();

        const author = await fixtureManager.createExternalAccount();
        await createPostWithHashtags(author, [
            'news',
            'newsletter',
            'ghost',
            'new_york',
            'newyork',
            '2026news',
        ]);

        hashtagSearchView = new HashtagSearchView(db);
    });

    it('should return hashtags starting with the query, exact match first', async () => {
        const results = await hashtagSearchView.search('news');

        expect(results).toEqual([{ name: 'news' }, { name: 'newsletter' }]);
    });

    it('should normalize the query', async () => {
        const results = await hashtagSearchView.search('  #NEWS ');

        expect(results).toEqual([{ name: 'news' }, { name: 'newsletter' }]);
    });

    it('should treat underscores in the query literally', async () => {
        const results = await hashtagSearchView.search('new_');

        expect(results).toEqual([{ name: 'new_york' }]);
    });

    it('should return hashtags starting with a query without letters', async () => {
        expect(await hashtagSearchView.search('#2026')).toEqual([
            { name: '2026news' },
        ]);
        expect(await hashtagSearchView.search('_')).toEqual([]);
    });

    it('should return no hashtags for a query that is not a valid hashtag', async () => {
        expect(await hashtagSearchView.search('#')).toEqual([]);
        expect(await hashtagSearchView.search('news letter')).toEqual([]);
        expect(await hashtagSearchView.search('%')).toEqual([]);
    });

    it('should limit the number of results', async () => {
        const author = await fixtureManager.createExternalAccount();
        await createPostWithHashtags(
            author,
            Array.from(
                { length: 15 },
                (_, index) => `tag${String(index).padStart(2, '0')}`,
            ),
        );

        const results = await hashtagSearchView.search('tag');

        expect(results).toHaveLength(10);
        expect(results[0]).toEqual({ name: 'tag00' });
    });

    it('should return the exact match before names that differ only by accent', async () => {
        const author = await fixtureManager.createExternalAccount();
        await createPostWithHashtags(author, ['café', 'cafe']);

        const results = await hashtagSearchView.search('cafe');

        expect(results).toEqual([{ name: 'cafe' }, { name: 'café' }]);
    });

    it('should not return hashtags that have no post', async () => {
        await db('hashtags').insert({ name: 'newsroom' });

        const results = await hashtagSearchView.search('news');

        expect(results).toEqual([{ name: 'news' }, { name: 'newsletter' }]);
    });

    it('should not return hashtags whose posts were deleted', async () => {
        const [author] = await fixtureManager.createInternalAccount();
        const post = await createPostWithHashtags(author, ['newsroom', 'news']);

        post.delete(author);
        await postRepository.save(post);

        const results = await hashtagSearchView.search('news');

        expect(results).toEqual([{ name: 'news' }, { name: 'newsletter' }]);
    });

    it('should return a hashtag that still has a post after another was deleted', async () => {
        const [author] = await fixtureManager.createInternalAccount();
        const deletedPost = await createPostWithHashtags(author, ['newsroom']);
        await createPostWithHashtags(author, ['newsroom']);

        deletedPost.delete(author);
        await postRepository.save(deletedPost);

        const results = await hashtagSearchView.search('newsr');

        expect(results).toEqual([{ name: 'newsroom' }]);
    });
});
