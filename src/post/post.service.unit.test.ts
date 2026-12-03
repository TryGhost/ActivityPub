import { describe, expect, it, vi } from 'vitest';

import { lookupObject, Note } from '@fedify/vocab';
import type { Logger } from '@logtape/logtape';

import type { Account } from '@/account/account.entity';
import type { AccountService } from '@/account/account.service';
import type { FedifyContextFactory } from '@/activitypub/fedify-context.factory';
import { error, getValue, isError, ok } from '@/core/result';
import type { ModerationService } from '@/moderation/moderation.service';
import type { Post } from '@/post/post.entity';
import type { KnexPostRepository } from '@/post/post.repository.knex';
import { PostService } from '@/post/post.service';
import type { ImageStorageService } from '@/storage/image-storage.service';

vi.mock('@fedify/vocab', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@fedify/vocab')>()),
    lookupObject: vi.fn(),
}));

describe('PostService', () => {
    it.each([20, 21])(
        'resolves at most 20 ancestors when the chain has %i',
        async (ancestorCount) => {
            const authorId = new URL('https://fixture.invalid/author');
            const ids = Array.from(
                { length: ancestorCount + 1 },
                (_, i) => new URL(`https://fixture.invalid/notes/${i}`),
            );
            const notes = new Map(
                ids.map((id, i) => [
                    id.href,
                    new Note({
                        id,
                        attribution: authorId,
                        replyTarget: ids[i + 1],
                        published: Temporal.Instant.from(
                            '2025-01-01T00:00:00Z',
                        ),
                    }),
                ]),
            );
            const lookup = vi.mocked(lookupObject);
            lookup
                .mockReset()
                .mockImplementation(
                    async (id) => notes.get(id.toString()) ?? null,
                );

            const saved: Post[] = [];
            const repository = {
                getByApId: vi.fn().mockResolvedValue(null),
                save: vi.fn(async (post: Post) => {
                    saved.push(post);
                    // Match the repository's assignment of an ID on insert.
                    Object.assign(post, { id: saved.length });
                }),
            };
            const service = new PostService(
                repository as unknown as KnexPostRepository,
                {
                    getByApId: async () => ({}) as Account,
                } as unknown as AccountService,
                {
                    getFedifyContext: () => ({
                        getDocumentLoader: async () => vi.fn(),
                    }),
                } as unknown as FedifyContextFactory,
                {} as ImageStorageService,
                {} as ModerationService,
                {} as Logger,
            );

            const result = await service.getByApId(ids[0]);
            if (isError(result)) {
                throw new Error('Expected the requested post to resolve');
            }
            const post = getValue(result);

            expect(lookup.mock.calls.map(([id]) => id)).toEqual(
                ids.slice(0, 21),
            );
            expect(saved.map((post) => post.apId)).toEqual(
                ids.slice(0, 21).reverse(),
            );
            expect(saved[0].inReplyTo).toBeNull();
            expect(post.inReplyTo).toBe(saved[19].id);
        },
    );

    it('should not save a note when any of its images fails verification', async () => {
        const goodImageUrl = new URL('https://example.com/good.jpg');
        const badImageUrl = new URL('https://example.com/missing.jpg');

        const postRepository = {
            save: vi.fn(),
        };

        const imageStorageService = {
            verifyFileUrl: vi.fn((url: URL) =>
                Promise.resolve(
                    url.href === goodImageUrl.href
                        ? ok(true)
                        : error('file-not-found'),
                ),
            ),
        };

        const postService = new PostService(
            postRepository as unknown as KnexPostRepository,
            {} as AccountService,
            {} as FedifyContextFactory,
            imageStorageService as unknown as ImageStorageService,
            {} as ModerationService,
            {} as Logger,
        );

        const result = await postService.createNote(
            {} as Account,
            'This is a test note',
            [{ url: goodImageUrl }, { url: badImageUrl }],
        );

        expect(result).toEqual(error('file-not-found'));
        expect(imageStorageService.verifyFileUrl).toHaveBeenCalledTimes(2);
        expect(postRepository.save).not.toHaveBeenCalled();
    });

    it('should be able to check if a post is liked by an account', async () => {
        const postId = 123;
        const accountId = 456;

        const postRepository = {
            isLikedByAccount: vi
                .fn()
                .mockImplementation((_postId, _accountId) => {
                    return _postId === postId && _accountId === accountId;
                }),
        };

        const postService = new PostService(
            postRepository as unknown as KnexPostRepository,
            {} as AccountService,
            {} as FedifyContextFactory,
            {} as ImageStorageService,
            {} as ModerationService,
            {} as Logger,
        );

        const result = await postService.isLikedByAccount(postId, accountId);

        expect(result).toBe(true);
    });

    it('should be able to check if a post is reposted by an account', async () => {
        const postId = 123;
        const accountId = 456;

        const postRepository = {
            isRepostedByAccount: vi
                .fn()
                .mockImplementation((_postId, _accountId) => {
                    return _postId === postId && _accountId === accountId;
                }),
        };

        const postService = new PostService(
            postRepository as unknown as KnexPostRepository,
            {} as AccountService,
            {} as FedifyContextFactory,
            {} as ImageStorageService,
            {} as ModerationService,
            {} as Logger,
        );

        const result = await postService.isRepostedByAccount(postId, accountId);

        expect(result).toBe(true);
    });

    it('should get outbox for an account', async () => {
        const accountId = 123;
        const cursor = '0';
        const pageSize = 10;
        const expectedPosts = [
            { id: 1, content: 'Post 1' },
            { id: 2, content: 'Post 2' },
        ];

        const postRepository = {
            getOutboxForAccount: vi.fn().mockResolvedValue(expectedPosts),
        };

        const postService = new PostService(
            postRepository as unknown as KnexPostRepository,
            {} as AccountService,
            {} as FedifyContextFactory,
            {} as ImageStorageService,
            {} as ModerationService,
            {} as Logger,
        );

        const result = await postService.getOutboxForAccount(
            accountId,
            cursor,
            pageSize,
        );

        expect(result).toEqual(expectedPosts);
        expect(postRepository.getOutboxForAccount).toHaveBeenCalledWith(
            accountId,
            cursor,
            pageSize,
        );
    });

    it('should get outbox item count for an account', async () => {
        const accountId = 123;
        const expectedCount = 5;

        const postRepository = {
            getOutboxItemCount: vi.fn().mockResolvedValue(expectedCount),
        };

        const postService = new PostService(
            postRepository as unknown as KnexPostRepository,
            {} as AccountService,
            {} as FedifyContextFactory,
            {} as ImageStorageService,
            {} as ModerationService,
            {} as Logger,
        );

        const result = await postService.getOutboxItemCount(accountId);

        expect(result).toBe(expectedCount);
        expect(postRepository.getOutboxItemCount).toHaveBeenCalledWith(
            accountId,
        );
    });
});
