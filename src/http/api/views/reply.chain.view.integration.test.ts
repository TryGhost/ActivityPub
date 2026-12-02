import { beforeAll, beforeEach, describe, expect, it } from 'vitest';

import type { Knex } from 'knex';

import { unsafeUnwrap } from '@/core/result';
import { QuotedPostView } from '@/http/api/views/quoted-post.view';
import { ReplyChainView } from '@/http/api/views/reply.chain.view';
import { type Post, PostType } from '@/post/post.entity';
import { createTestDb } from '@/test/db';
import { createFixtureManager, type FixtureManager } from '@/test/fixtures';

/**
 * This will setup the database with a bunch of posts centered around a single post.
 * The post will have an ancestor chain of MAX_ANCESTOR_DEPTH + 5 posts - to ensure pagination of ancestors
 * The post will have MAX_CHILDREN_COUNT + 5 replies - to ensure pagination of children
 * Each reply will have:
 *  - If it is even indexed, it will have a number of replies equal to its index - this covers the case where a reply has no chain
 *  - If it is odd indexed, it will have a reply chain of length equal to its index - this covers the case where a chain is paginated
 */
async function setupPosts(fixtureManager: FixtureManager) {
    const [account] = await fixtureManager.createInternalAccount();

    let postsToCreate = ReplyChainView.MAX_ANCESTOR_DEPTH + 6;
    const posts: Post[] = [];
    while (postsToCreate-- > 0) {
        const post = await fixtureManager.createPost(account, {
            inReplyTo: posts[posts.length - 1],
        });
        posts.push(post);
    }

    const ancestors = posts.slice(0, -1);
    const post = posts[posts.length - 1];

    let repliesToCreate = ReplyChainView.MAX_CHILDREN_COUNT + 5;
    const replies: Post[] = [];
    while (repliesToCreate-- > 0) {
        const reply = await fixtureManager.createPost(account, {
            inReplyTo: post,
        });
        replies.push(reply);
    }

    const chains: Post[][] = [];
    for (let i = 0; i < replies.length; i++) {
        const chain: Post[] = [];
        chains.push(chain);
        if (i % 2 === 0) {
            let replyCount = i;
            while (replyCount-- > 0) {
                await fixtureManager.createPost(account, {
                    inReplyTo: replies[i],
                });
            }
        } else {
            let replyToChain = replies[i];
            let chainLength = i;
            while (chainLength-- > 0) {
                replyToChain = await fixtureManager.createPost(account, {
                    inReplyTo: replyToChain,
                });
                chain.push(replyToChain);
            }
        }
    }

    return {
        ancestors,
        post,
        replies,
        chains,
    };
}

const STYLED_CONTENT =
    '<p id="intro" class="lead" style="color:red"><a href="https://example.com" class="button">link</a></p>';
const INLINE_CONTENT = '<p><a href="https://example.com">link</a></p>';

describe('ReplyChainView', () => {
    let db: Knex;
    let fixtureManager: FixtureManager;

    beforeAll(async () => {
        db = await createTestDb();
        fixtureManager = createFixtureManager(db);
    });

    beforeEach(async () => {
        await fixtureManager.reset();
    });

    describe('getAncestors', () => {
        it('should return the paginated ancestors of a post', async () => {
            const { ancestors, post } = await setupPosts(fixtureManager);

            const replyChainView = new ReplyChainView(
                db,
                new QuotedPostView(db),
            );
            // @ts-expect-error Property 'getAncestors' is private and only accessible within class 'ReplyChainView'
            const result = await replyChainView.getAncestors(
                post.author.id,
                post.apId,
            );

            expect(result).toHaveLength(ReplyChainView.MAX_ANCESTOR_DEPTH);
            expect(result[0].post_ap_id).toBe(
                ancestors[ancestors.length - ReplyChainView.MAX_ANCESTOR_DEPTH]
                    .apId.href,
            );

            // @ts-expect-error Property 'getAncestors' is private and only accessible within class 'ReplyChainView'
            const remainingAncestors = await replyChainView.getAncestors(
                post.author.id,
                new URL(result[0].post_ap_id),
            );

            expect(remainingAncestors).toHaveLength(5);
            expect(remainingAncestors[0].post_ap_id).toBe(
                ancestors[0].apId.href,
            );
        });
    });

    describe('getChildren', () => {
        it('should return the paginated children of a post with replies chain', async () => {
            const { post, replies, chains } = await setupPosts(fixtureManager);

            const replyChainView = new ReplyChainView(
                db,
                new QuotedPostView(db),
            );
            // @ts-expect-error Property 'getChildren' is private and only accessible within class 'ReplyChainView'
            const children = await replyChainView.getChildren(
                post.author.id,
                post.id!,
            );

            const expectedResults: string[] = [];

            for (let i = 0; i < ReplyChainView.MAX_CHILDREN_COUNT + 1; i++) {
                const child = replies[i];
                expectedResults.push(child.apId.href);
                const chain = chains[i];
                const expectedChain = chain
                    .slice(0, ReplyChainView.MAX_CHILDREN_DEPTH + 1)
                    .map((post) => post.apId.href);
                expectedResults.push(...expectedChain);
            }

            const resultIds = children.map((c) => c.post_ap_id);

            expect(resultIds).toEqual(expectedResults);
        });

        it('should be able to return the next page of children', async () => {
            const { post, replies } = await setupPosts(fixtureManager);

            const replyChainView = new ReplyChainView(
                db,
                new QuotedPostView(db),
            );

            // @ts-expect-error Property 'getChildren' is private and only accessible within class 'ReplyChainView'
            const children = await replyChainView.getChildren(
                post.author.id,
                post.id!,
            );

            const topLevelChildrenFromFirstPage = children.filter(
                (c) => c.post_in_reply_to === post.id,
            );
            const lastChild =
                topLevelChildrenFromFirstPage[
                    topLevelChildrenFromFirstPage.length - 1
                ];

            const cursor = lastChild.post_published_at;

            // @ts-expect-error Property 'getChildren' is private and only accessible within class 'ReplyChainView'
            const nextChildren = await replyChainView.getChildren(
                post.author.id,
                post.id!,
                cursor.toISOString(),
            );

            const topLevelChildrenFromSecondPage = nextChildren.filter(
                (c) => c.post_in_reply_to === post.id,
            );

            expect(
                topLevelChildrenFromFirstPage.length +
                    topLevelChildrenFromSecondPage.length,
            ).toBe(15);

            const expectedIds = replies.map((r) => r.apId.href);
            const resultIds = topLevelChildrenFromFirstPage
                .map((c) => c.post_ap_id)
                .concat(
                    topLevelChildrenFromSecondPage.map((c) => c.post_ap_id),
                );

            expect(resultIds).toEqual(expectedIds);
        });
    });

    describe('getReplyChain', () => {
        it('should return the reply chain for a post', async () => {
            const { post } = await setupPosts(fixtureManager);

            const replyChainView = new ReplyChainView(
                db,
                new QuotedPostView(db),
            );

            const replyChainResult = await replyChainView.getReplyChain(
                post.author.id,
                post.apId,
            );

            const replyChain = unsafeUnwrap(replyChainResult);

            expect(replyChain.ancestors.chain).toHaveLength(
                ReplyChainView.MAX_ANCESTOR_DEPTH,
            );
            expect(replyChain.children).toHaveLength(
                ReplyChainView.MAX_CHILDREN_COUNT,
            );
        });

        it('should correctly set hasMore for ancestors when there are more ancestors', async () => {
            const { ancestors, post } = await setupPosts(fixtureManager);

            const replyChainView = new ReplyChainView(
                db,
                new QuotedPostView(db),
            );

            const replyChainResult = await replyChainView.getReplyChain(
                post.author.id,
                post.apId,
            );

            const replyChain = unsafeUnwrap(replyChainResult);

            // We created MAX_ANCESTOR_DEPTH + 5 ancestors, but only MAX_ANCESTOR_DEPTH are returned
            expect(replyChain.ancestors.chain).toHaveLength(
                ReplyChainView.MAX_ANCESTOR_DEPTH,
            );
            expect(replyChain.ancestors.hasMore).toBe(true);

            // Verify the ancestors are in the correct order (oldest to newest)
            const expectedAncestorIds = ancestors
                .slice(-ReplyChainView.MAX_ANCESTOR_DEPTH)
                .map((a) => a.apId.href);
            const actualAncestorIds = replyChain.ancestors.chain.map(
                (a) => a.id,
            );
            expect(actualAncestorIds).toEqual(expectedAncestorIds);
        });

        it('should correctly set hasMore for ancestors when there are no more ancestors', async () => {
            const { ancestors } = await setupPosts(fixtureManager);

            const replyChainView = new ReplyChainView(
                db,
                new QuotedPostView(db),
            );

            // Get the reply chain for the oldest ancestor (which has no parent)
            const oldestAncestor = ancestors[0];
            const replyChainResult = await replyChainView.getReplyChain(
                oldestAncestor.author.id,
                oldestAncestor.apId,
            );

            const replyChain = unsafeUnwrap(replyChainResult);

            expect(replyChain.ancestors.chain).toHaveLength(0);
            expect(replyChain.ancestors.hasMore).toBe(false);
        });

        it('should correctly set hasMore for children chains', async () => {
            const { post, replies, chains } = await setupPosts(fixtureManager);

            const replyChainView = new ReplyChainView(
                db,
                new QuotedPostView(db),
            );

            const replyChainResult = await replyChainView.getReplyChain(
                post.author.id,
                post.apId,
            );

            const replyChain = unsafeUnwrap(replyChainResult);

            // Check children with different chain lengths
            for (let i = 0; i < replyChain.children.length; i++) {
                const child = replyChain.children[i];
                const expectedReply = replies[i];
                const expectedChain = chains[i];

                expect(child.post.id).toBe(expectedReply.apId.href);

                if (i % 2 === 0) {
                    // Even indexed replies have no chain
                    expect(child.chain).toHaveLength(0);
                    expect(child.hasMore).toBe(false);
                } else {
                    // Odd indexed replies have a chain of length equal to their index
                    const expectedChainLength = Math.min(
                        i,
                        ReplyChainView.MAX_CHILDREN_DEPTH,
                    );
                    expect(child.chain).toHaveLength(expectedChainLength);

                    // hasMore should be true if the chain is longer than MAX_CHILDREN_DEPTH
                    expect(child.hasMore).toBe(
                        i > ReplyChainView.MAX_CHILDREN_DEPTH,
                    );

                    // Verify the chain posts are correct
                    const actualChainIds = child.chain.map((c) => c.id);
                    const expectedChainIds = expectedChain
                        .slice(0, expectedChainLength)
                        .map((c) => c.apId.href);
                    expect(actualChainIds).toEqual(expectedChainIds);
                }
            }
        });

        it('should correctly set next cursor when there are more children', async () => {
            const { post } = await setupPosts(fixtureManager);

            const replyChainView = new ReplyChainView(
                db,
                new QuotedPostView(db),
            );

            const replyChainResult = await replyChainView.getReplyChain(
                post.author.id,
                post.apId,
            );

            const replyChain = unsafeUnwrap(replyChainResult);

            // We created MAX_CHILDREN_COUNT + 5 children, so there should be a next cursor
            expect(replyChain.next).not.toBeNull();
            expect(replyChain.next).toBe(
                replyChain.children[
                    replyChain.children.length - 1
                ].post.publishedAt.toISOString(),
            );
        });

        it('should correctly paginate through all children', async () => {
            const { post, replies } = await setupPosts(fixtureManager);

            const replyChainView = new ReplyChainView(
                db,
                new QuotedPostView(db),
            );

            // Get first page
            const firstPageResult = await replyChainView.getReplyChain(
                post.author.id,
                post.apId,
            );
            const firstPage = unsafeUnwrap(firstPageResult);

            expect(firstPage.children).toHaveLength(
                ReplyChainView.MAX_CHILDREN_COUNT,
            );
            expect(firstPage.next).not.toBeNull();

            // Get second page
            const secondPageResult = await replyChainView.getReplyChain(
                post.author.id,
                post.apId,
                firstPage.next!,
            );
            const secondPage = unsafeUnwrap(secondPageResult);

            // Should have the remaining 5 children
            expect(secondPage.children).toHaveLength(5);
            expect(secondPage.next).toBeNull();

            // Verify all children are accounted for
            const allChildrenIds = [
                ...firstPage.children.map((c) => c.post.id),
                ...secondPage.children.map((c) => c.post.id),
            ];
            const expectedChildrenIds = replies.map((r) => r.apId.href);
            expect(allChildrenIds).toEqual(expectedChildrenIds);

            // Verify ancestors are the same in both pages
            expect(secondPage.ancestors.chain).toEqual(
                firstPage.ancestors.chain,
            );
            expect(secondPage.ancestors.hasMore).toBe(
                firstPage.ancestors.hasMore,
            );
        });

        it('should handle posts with no children', async () => {
            const { chains } = await setupPosts(fixtureManager);

            const replyChainView = new ReplyChainView(
                db,
                new QuotedPostView(db),
            );

            // Get a post from deep in a chain that has no children
            const leafPost = chains[1][chains[1].length - 1];

            const replyChainResult = await replyChainView.getReplyChain(
                leafPost.author.id,
                leafPost.apId,
            );

            const replyChain = unsafeUnwrap(replyChainResult);

            expect(replyChain.children).toHaveLength(0);
            expect(replyChain.next).toBeNull();
            expect(replyChain.ancestors.chain.length).toBeGreaterThan(0);
            expect(replyChain.ancestors.hasMore).toBe(true);
        });

        it('should handle posts in the middle of a chain', async () => {
            const { chains } = await setupPosts(fixtureManager);

            const replyChainView = new ReplyChainView(
                db,
                new QuotedPostView(db),
            );

            // Get a post from the middle of a chain (chain index 7, post 3 in the chain)
            const middlePost = chains[7][2];

            const replyChainResult = await replyChainView.getReplyChain(
                middlePost.author.id,
                middlePost.apId,
            );

            const replyChain = unsafeUnwrap(replyChainResult);

            // Should have ancestors up to MAX_ANCESTOR_DEPTH
            expect(replyChain.ancestors.chain.length).toBeGreaterThan(0);
            expect(replyChain.ancestors.hasMore).toBe(true);

            // Should have exactly one child (the next post in the chain)
            expect(replyChain.children).toHaveLength(1);
            expect(replyChain.children[0].post.id).toBe(chains[7][3].apId.href);

            // The child should have its own chain
            expect(replyChain.children[0].chain.length).toBeGreaterThan(0);
            expect(replyChain.children[0].hasMore).toBe(false); // Chain 7 has 7 posts, post 3 has 3 more in chain
        });

        it('should return not-found error for non-existent post', async () => {
            const [account] = await fixtureManager.createInternalAccount();

            const replyChainView = new ReplyChainView(
                db,
                new QuotedPostView(db),
            );

            const replyChainResult = await replyChainView.getReplyChain(
                account.id,
                new URL('https://example.com/non-existent-post'),
            );

            expect(replyChainResult).toEqual(['not-found', null]);
        });

        it('should include sensitive and content warning fields for remote posts', async () => {
            const [viewer] = await fixtureManager.createInternalAccount();
            const author = await fixtureManager.createExternalAccount();

            const post = await fixtureManager.createPost(author);

            await db('posts').where({ id: post.id }).update({
                sensitive: true,
                summary: null,
                content_warning: 'Sensitive topic',
            });

            const replyChainView = new ReplyChainView(
                db,
                new QuotedPostView(db),
            );
            const replyChainResult = await replyChainView.getReplyChain(
                viewer.id,
                post.apId,
            );

            const replyChain = unsafeUnwrap(replyChainResult);

            expect(replyChain.post).toMatchObject({
                sensitive: true,
                summary: null,
                contentWarning: 'Sensitive topic',
            });
        });

        it('should strictly sanitise notes and replies', async () => {
            const [viewer] = await fixtureManager.createInternalAccount();
            const author = await fixtureManager.createExternalAccount();

            const note = await fixtureManager.createPost(author);
            const reply = await fixtureManager.createPost(author, {
                inReplyTo: note,
            });

            await db('posts')
                .whereIn('id', [note.id, reply.id])
                .update({ content: STYLED_CONTENT });

            const replyChain = unsafeUnwrap(
                await new ReplyChainView(
                    db,
                    new QuotedPostView(db),
                ).getReplyChain(viewer.id, note.apId),
            );

            expect(replyChain.post.content).toBe(INLINE_CONTENT);
            expect(replyChain.children[0].post.content).toBe(INLINE_CONTENT);
        });

        it('should sanitise articles and their replies for inline rendering', async () => {
            const [viewer] = await fixtureManager.createInternalAccount();
            const author = await fixtureManager.createExternalAccount();

            const article = await fixtureManager.createPost(author, {
                type: PostType.Article,
            });
            const reply = await fixtureManager.createPost(author, {
                inReplyTo: article,
            });

            await db('posts')
                .whereIn('id', [article.id, reply.id])
                .update({ content: STYLED_CONTENT });

            const replyChain = unsafeUnwrap(
                await new ReplyChainView(
                    db,
                    new QuotedPostView(db),
                ).getReplyChain(viewer.id, article.apId),
            );

            expect(replyChain.post.content).toBe(INLINE_CONTENT);
            expect(replyChain.children[0].post.content).toBe(INLINE_CONTENT);
        });

        it('should return an article as stored for the reader, and sanitise its replies', async () => {
            const [viewer] = await fixtureManager.createInternalAccount();
            const author = await fixtureManager.createExternalAccount();

            const article = await fixtureManager.createPost(author, {
                type: PostType.Article,
            });
            const reply = await fixtureManager.createPost(author, {
                inReplyTo: article,
            });

            await db('posts')
                .whereIn('id', [article.id, reply.id])
                .update({ content: STYLED_CONTENT });

            const replyChain = unsafeUnwrap(
                await new ReplyChainView(
                    db,
                    new QuotedPostView(db),
                ).getReplyChain(viewer.id, article.apId, undefined, true),
            );

            expect(replyChain.post.content).toBe(STYLED_CONTENT);
            expect(replyChain.children[0].post.content).toBe(INLINE_CONTENT);
        });

        it('should sanitise notes for the reader', async () => {
            const [viewer] = await fixtureManager.createInternalAccount();
            const author = await fixtureManager.createExternalAccount();

            const note = await fixtureManager.createPost(author);

            await db('posts')
                .where({ id: note.id })
                .update({ content: STYLED_CONTENT });

            const replyChain = unsafeUnwrap(
                await new ReplyChainView(
                    db,
                    new QuotedPostView(db),
                ).getReplyChain(viewer.id, note.apId, undefined, true),
            );

            expect(replyChain.post.content).toBe(INLINE_CONTENT);
        });

        it('should return deleted posts as tombstones in ancestors', async () => {
            const [account] = await fixtureManager.createInternalAccount();

            // Create a chain of posts
            const post1 = await fixtureManager.createPost(account);
            const post2 = await fixtureManager.createPost(account, {
                inReplyTo: post1,
            });
            const post3 = await fixtureManager.createPost(account, {
                inReplyTo: post2,
            });
            const post4 = await fixtureManager.createPost(account, {
                inReplyTo: post3,
            });

            // Delete post2
            await db('posts')
                .where({ id: post2.id })
                .update({ deleted_at: new Date() });

            const replyChainView = new ReplyChainView(
                db,
                new QuotedPostView(db),
            );
            const replyChainResult = await replyChainView.getReplyChain(
                account.id,
                post4.apId,
            );

            const replyChain = unsafeUnwrap(replyChainResult);

            // Should include all ancestors, with deleted post as tombstone
            const ancestorIds = replyChain.ancestors.chain.map((a) => a.id);
            expect(ancestorIds).toContain(post1.apId.href);
            expect(ancestorIds).toContain(post2.apId.href);
            expect(ancestorIds).toContain(post3.apId.href);

            // Find the deleted post (post2) in the ancestors
            const deletedAncestor = replyChain.ancestors.chain.find(
                (a) => a.id === post2.apId.href,
            );

            // Verify it's a tombstone
            expect(deletedAncestor).toBeDefined();
            expect(deletedAncestor!.type).toBe(2); // PostType.Tombstone
            expect(deletedAncestor!.title).toBe('');
            expect(deletedAncestor!.content).toBe('');
            expect(deletedAncestor!.excerpt).toBe('');
            expect(deletedAncestor!.summary).toBeNull();
            expect(deletedAncestor!.featureImageUrl).toBeNull();
            expect(deletedAncestor!.attachments).toEqual([]);
        });

        it('should not include deleted posts in children', async () => {
            const [account] = await fixtureManager.createInternalAccount();

            const post = await fixtureManager.createPost(account);
            const reply1 = await fixtureManager.createPost(account, {
                inReplyTo: post,
            });
            const reply2 = await fixtureManager.createPost(account, {
                inReplyTo: post,
            });
            const reply3 = await fixtureManager.createPost(account, {
                inReplyTo: post,
            });

            // Delete reply2
            await db('posts')
                .where({ id: reply2.id })
                .update({ deleted_at: new Date() });

            const replyChainView = new ReplyChainView(
                db,
                new QuotedPostView(db),
            );
            const replyChainResult = await replyChainView.getReplyChain(
                account.id,
                post.apId,
            );

            const replyChain = unsafeUnwrap(replyChainResult);

            // Should only include non-deleted children
            const childIds = replyChain.children.map((c) => c.post.id);
            expect(childIds).toContain(reply1.apId.href);
            expect(childIds).not.toContain(reply2.apId.href);
            expect(childIds).toContain(reply3.apId.href);
            expect(replyChain.children).toHaveLength(2);
        });

        it('should not include deleted posts in reply chains', async () => {
            const [account] = await fixtureManager.createInternalAccount();

            const post = await fixtureManager.createPost(account);
            const reply = await fixtureManager.createPost(account, {
                inReplyTo: post,
            });
            const chainPost1 = await fixtureManager.createPost(account, {
                inReplyTo: reply,
            });
            const chainPost2 = await fixtureManager.createPost(account, {
                inReplyTo: chainPost1,
            });
            const chainPost3 = await fixtureManager.createPost(account, {
                inReplyTo: chainPost2,
            });

            // Delete chainPost2
            await db('posts')
                .where({ id: chainPost2.id })
                .update({ deleted_at: new Date() });

            const replyChainView = new ReplyChainView(
                db,
                new QuotedPostView(db),
            );
            const replyChainResult = await replyChainView.getReplyChain(
                account.id,
                post.apId,
            );

            const replyChain = unsafeUnwrap(replyChainResult);

            // Should have the reply as a child
            expect(replyChain.children).toHaveLength(1);
            expect(replyChain.children[0].post.id).toBe(reply.apId.href);

            // The chain should only include non-deleted posts
            const chainIds = replyChain.children[0].chain.map((c) => c.id);
            expect(chainIds).toContain(chainPost1.apId.href);
            expect(chainIds).not.toContain(chainPost2.apId.href);
            // chainPost3 should not be included because its parent (chainPost2) is deleted
            expect(chainIds).not.toContain(chainPost3.apId.href);
        });

        it('should handle deleted posts at the beginning of a chain', async () => {
            const [account] = await fixtureManager.createInternalAccount();

            const post = await fixtureManager.createPost(account);
            const reply = await fixtureManager.createPost(account, {
                inReplyTo: post,
            });
            const chainPost1 = await fixtureManager.createPost(account, {
                inReplyTo: reply,
            });
            const chainPost2 = await fixtureManager.createPost(account, {
                inReplyTo: chainPost1,
            });

            // Delete the first post in the chain
            await db('posts')
                .where({ id: reply.id })
                .update({ deleted_at: new Date() });

            const replyChainView = new ReplyChainView(
                db,
                new QuotedPostView(db),
            );
            const replyChainResult = await replyChainView.getReplyChain(
                account.id,
                post.apId,
            );

            const replyChain = unsafeUnwrap(replyChainResult);

            // Should not include the deleted reply or its chain
            const childIds = replyChain.children.map((c) => c.post.id);
            expect(childIds).not.toContain(reply.apId.href);
            expect(childIds).not.toContain(chainPost1.apId.href);
            expect(childIds).not.toContain(chainPost2.apId.href);
            expect(replyChain.children).toHaveLength(0);
        });

        it('should return not-found error when querying a deleted post', async () => {
            const [account] = await fixtureManager.createInternalAccount();

            const post = await fixtureManager.createPost(account);

            // Delete the post
            await db('posts')
                .where({ id: post.id })
                .update({ deleted_at: new Date() });

            const replyChainView = new ReplyChainView(
                db,
                new QuotedPostView(db),
            );
            const replyChainResult = await replyChainView.getReplyChain(
                account.id,
                post.apId,
            );

            expect(replyChainResult).toEqual(['not-found', null]);
        });

        it('should correctly handle pagination with deleted posts', async () => {
            const [account] = await fixtureManager.createInternalAccount();

            const post = await fixtureManager.createPost(account);
            const replies: Post[] = [];

            // Create 15 replies
            for (let i = 0; i < 15; i++) {
                const reply = await fixtureManager.createPost(account, {
                    inReplyTo: post,
                });
                replies.push(reply);
            }

            // Delete some replies (indices 2, 5, 8, 11)
            const indicesToDelete = [2, 5, 8, 11];
            for (const index of indicesToDelete) {
                await db('posts')
                    .where({ id: replies[index].id })
                    .update({ deleted_at: new Date() });
            }

            const replyChainView = new ReplyChainView(
                db,
                new QuotedPostView(db),
            );

            // Get first page
            const firstPageResult = await replyChainView.getReplyChain(
                account.id,
                post.apId,
            );
            const firstPage = unsafeUnwrap(firstPageResult);

            // Should have MAX_CHILDREN_COUNT non-deleted children
            expect(firstPage.children).toHaveLength(
                ReplyChainView.MAX_CHILDREN_COUNT,
            );

            // Verify none of the children are deleted posts
            const firstPageIds = firstPage.children.map((c) => c.post.id);
            for (const index of indicesToDelete) {
                expect(firstPageIds).not.toContain(replies[index].apId.href);
            }

            // Get second page
            const secondPageResult = await replyChainView.getReplyChain(
                account.id,
                post.apId,
                firstPage.next!,
            );
            const secondPage = unsafeUnwrap(secondPageResult);

            // Should have the remaining non-deleted children (15 - 4 deleted - 10 from first page = 1)
            expect(secondPage.children).toHaveLength(1);

            // Verify all non-deleted replies are accounted for
            const allChildrenIds = [
                ...firstPageIds,
                ...secondPage.children.map((c) => c.post.id),
            ];
            expect(allChildrenIds).toHaveLength(11); // 15 - 4 deleted

            // Verify deleted replies are not included
            for (const index of indicesToDelete) {
                expect(allChildrenIds).not.toContain(replies[index].apId.href);
            }
        });
    });

    describe('followedByMe flag', () => {
        it('should correctly set followedByMe flag for authors in reply chain', async () => {
            // Create multiple accounts - viewing user, followed authors, and unfollowed authors
            const [viewingUser] = await fixtureManager.createInternalAccount();
            const [followedAuthor1] =
                await fixtureManager.createInternalAccount();
            const [followedAuthor2] =
                await fixtureManager.createInternalAccount();
            const [unfollowedAuthor1] =
                await fixtureManager.createInternalAccount();
            const [unfollowedAuthor2] =
                await fixtureManager.createInternalAccount();

            // Set up follow relationships - viewingUser follows followedAuthor1 and followedAuthor2
            await fixtureManager.createFollow(viewingUser, followedAuthor1);
            await fixtureManager.createFollow(viewingUser, followedAuthor2);

            // Create a reply chain with mixed authors:
            // unfollowedAuthor1 -> followedAuthor1 -> unfollowedAuthor2 -> followedAuthor2 -> viewingUser
            const post1 = await fixtureManager.createPost(unfollowedAuthor1);
            const post2 = await fixtureManager.createPost(followedAuthor1, {
                inReplyTo: post1,
            });
            const post3 = await fixtureManager.createPost(unfollowedAuthor2, {
                inReplyTo: post2,
            });
            const post4 = await fixtureManager.createPost(followedAuthor2, {
                inReplyTo: post3,
            });
            const post5 = await fixtureManager.createPost(viewingUser, {
                inReplyTo: post4,
            });

            // Create some child replies with mixed authors
            const child1 = await fixtureManager.createPost(followedAuthor1, {
                inReplyTo: post5,
            });
            const child2 = await fixtureManager.createPost(unfollowedAuthor1, {
                inReplyTo: post5,
            });
            const childChain1 = await fixtureManager.createPost(
                unfollowedAuthor2,
                {
                    inReplyTo: child1,
                },
            );
            const childChain2 = await fixtureManager.createPost(
                followedAuthor2,
                {
                    inReplyTo: childChain1,
                },
            );

            const replyChainView = new ReplyChainView(
                db,
                new QuotedPostView(db),
            );
            const replyChainResult = await replyChainView.getReplyChain(
                viewingUser.id,
                post5.apId,
            );

            const replyChain = unsafeUnwrap(replyChainResult);

            // Verify ancestors have correct followedByMe flags
            expect(replyChain.ancestors.chain).toHaveLength(4);

            // post1 by unfollowedAuthor1 - should be false
            const ancestor1 = replyChain.ancestors.chain.find(
                (a) => a.id === post1.apId.href,
            );
            expect(ancestor1).toBeDefined();
            expect(ancestor1!.author.followedByMe).toBe(false);

            // post2 by followedAuthor1 - should be true
            const ancestor2 = replyChain.ancestors.chain.find(
                (a) => a.id === post2.apId.href,
            );
            expect(ancestor2).toBeDefined();
            expect(ancestor2!.author.followedByMe).toBe(true);

            // post3 by unfollowedAuthor2 - should be false
            const ancestor3 = replyChain.ancestors.chain.find(
                (a) => a.id === post3.apId.href,
            );
            expect(ancestor3).toBeDefined();
            expect(ancestor3!.author.followedByMe).toBe(false);

            // post4 by followedAuthor2 - should be true
            const ancestor4 = replyChain.ancestors.chain.find(
                (a) => a.id === post4.apId.href,
            );
            expect(ancestor4).toBeDefined();
            expect(ancestor4!.author.followedByMe).toBe(true);

            // Verify the current post (by viewingUser) has correct flag
            expect(replyChain.post.author.followedByMe).toBe(false); // Users don't follow themselves

            // Verify children have correct followedByMe flags
            expect(replyChain.children).toHaveLength(2);

            // child1 by followedAuthor1 - should be true
            const childPost1 = replyChain.children.find(
                (c) => c.post.id === child1.apId.href,
            );
            expect(childPost1).toBeDefined();
            expect(childPost1!.post.author.followedByMe).toBe(true);

            // child2 by unfollowedAuthor1 - should be false
            const childPost2 = replyChain.children.find(
                (c) => c.post.id === child2.apId.href,
            );
            expect(childPost2).toBeDefined();
            expect(childPost2!.post.author.followedByMe).toBe(false);

            // Verify chain posts have correct followedByMe flags
            expect(childPost1!.chain).toHaveLength(2);

            // childChain1 by unfollowedAuthor2 - should be false
            const chainPost1 = childPost1!.chain.find(
                (c) => c.id === childChain1.apId.href,
            );
            expect(chainPost1).toBeDefined();
            expect(chainPost1!.author.followedByMe).toBe(false);

            // childChain2 by followedAuthor2 - should be true
            const chainPost2 = childPost1!.chain.find(
                (c) => c.id === childChain2.apId.href,
            );
            expect(chainPost2).toBeDefined();
            expect(chainPost2!.author.followedByMe).toBe(true);
        });

        it('should handle followedByMe flag for deleted posts (tombstones)', async () => {
            const [viewingUser] = await fixtureManager.createInternalAccount();
            const [followedAuthor] =
                await fixtureManager.createInternalAccount();
            const [unfollowedAuthor] =
                await fixtureManager.createInternalAccount();

            // Set up follow relationship
            await fixtureManager.createFollow(viewingUser, followedAuthor);

            // Create posts
            const post1 = await fixtureManager.createPost(followedAuthor);
            const post2 = await fixtureManager.createPost(unfollowedAuthor, {
                inReplyTo: post1,
            });
            const post3 = await fixtureManager.createPost(viewingUser, {
                inReplyTo: post2,
            });

            // Delete post2 (by unfollowedAuthor)
            await db('posts')
                .where({ id: post2.id })
                .update({ deleted_at: new Date() });

            const replyChainView = new ReplyChainView(
                db,
                new QuotedPostView(db),
            );
            const replyChainResult = await replyChainView.getReplyChain(
                viewingUser.id,
                post3.apId,
            );

            const replyChain = unsafeUnwrap(replyChainResult);

            // Find the tombstone in ancestors
            const tombstone = replyChain.ancestors.chain.find(
                (a) => a.type === 2,
            ); // PostType.Tombstone
            expect(tombstone).toBeDefined();

            // Tombstones should always have followedByMe as false
            expect(tombstone!.author.followedByMe).toBe(false);
        });
    });

    describe('quotes', () => {
        it('embeds the quoted post in the post, its ancestors and its replies', async () => {
            const [viewingUser] = await fixtureManager.createInternalAccount();
            const author = await fixtureManager.createExternalAccount();
            const quoted = await fixtureManager.createPost(author);

            const parent = await fixtureManager.createPost(author, {
                quote: quoted,
            });
            const post = await fixtureManager.createPost(author, {
                inReplyTo: parent,
                quote: quoted,
            });
            const reply = await fixtureManager.createPost(author, {
                inReplyTo: post,
            });

            const replyChainView = new ReplyChainView(
                db,
                new QuotedPostView(db),
            );
            const replyChain = unsafeUnwrap(
                await replyChainView.getReplyChain(viewingUser.id, post.apId),
            );

            expect(replyChain.post.quote?.id).toBe(quoted.apId.href);
            expect(replyChain.ancestors.chain[0].id).toBe(parent.apId.href);
            expect(replyChain.ancestors.chain[0].quote?.id).toBe(
                quoted.apId.href,
            );
            expect(replyChain.children[0].post.id).toBe(reply.apId.href);
            expect(replyChain.children[0].post.quote).toBeNull();
        });
    });
});
