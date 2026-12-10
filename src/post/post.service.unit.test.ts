import { describe, expect, it, vi } from 'vitest';

import { Hashtag, lookupObject, Note, PUBLIC_COLLECTION } from '@fedify/vocab';
import type { Logger } from '@logtape/logtape';

import type { Account } from '@/account/account.entity';
import type { AccountService } from '@/account/account.service';
import type { FedifyContextFactory } from '@/activitypub/fedify-context.factory';
import { error, ok } from '@/core/result';
import type { ModerationService } from '@/moderation/moderation.service';
import { MAX_HASHTAGS_PER_POST } from '@/post/hashtag';
import type { Post } from '@/post/post.entity';
import type { KnexPostRepository } from '@/post/post.repository.knex';
import { PostService } from '@/post/post.service';
import type { ImageStorageService } from '@/storage/image-storage.service';

vi.mock('@fedify/vocab', async () => {
    const actual = await vi.importActual('@fedify/vocab');
    return {
        ...actual,
        lookupObject: vi.fn(),
    };
});

describe('PostService', () => {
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

    describe('getByApId', () => {
        it('should keep a limited number of distinct hashtags from a post with a very large tag array', async () => {
            const apId = new URL('https://example.com/note/many-hashtags');
            const authorApId = new URL('https://example.com/users/author');
            const author = { id: 1, apId: authorApId } as Account;

            const tags = [
                new Hashtag({ name: '#Repeated' }),
                new Hashtag({ name: '#repeated' }),
                new Hashtag({ name: '#not valid' }),
                new Hashtag({ name: `#${'a'.repeat(101)}` }),
                ...Array.from(
                    { length: 5000 },
                    (_, index) => new Hashtag({ name: `#tag${index}x` }),
                ),
            ];

            vi.mocked(lookupObject).mockResolvedValue(
                new Note({
                    id: apId,
                    content: 'Hello',
                    published: Temporal.Instant.from('2024-01-01T00:00:00Z'),
                    attribution: authorApId,
                    tos: [PUBLIC_COLLECTION],
                    tags,
                }),
            );

            const savedPosts: Post[] = [];
            const postRepository = {
                getByApId: vi.fn().mockResolvedValue(null),
                save: vi.fn((post: Post) => {
                    savedPosts.push(post);
                    return Promise.resolve();
                }),
            };
            const accountService = {
                getByApId: vi.fn().mockResolvedValue(author),
            };
            const fedifyContextFactory = {
                getFedifyContext: vi.fn().mockReturnValue({
                    getDocumentLoader: vi.fn().mockResolvedValue(vi.fn()),
                    data: { logger: {} },
                }),
            };

            const postService = new PostService(
                postRepository as unknown as KnexPostRepository,
                accountService as unknown as AccountService,
                fedifyContextFactory as unknown as FedifyContextFactory,
                {} as ImageStorageService,
                {} as ModerationService,
                {} as Logger,
            );

            await postService.getByApId(apId);

            const hashtags = savedPosts[0].getChangedHashtags();

            expect(hashtags).toHaveLength(MAX_HASHTAGS_PER_POST);
            expect(hashtags?.slice(0, 3)).toEqual([
                'repeated',
                'tag0x',
                'tag1x',
            ]);
            expect(new Set(hashtags).size).toBe(MAX_HASHTAGS_PER_POST);
        });
    });
});
