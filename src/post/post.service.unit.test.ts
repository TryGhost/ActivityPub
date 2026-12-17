import { describe, expect, it, vi } from 'vitest';

import { lookupObject, Mention, Note, PUBLIC_COLLECTION } from '@fedify/vocab';
import type { Logger } from '@logtape/logtape';

import type { Account } from '@/account/account.entity';
import type { AccountService } from '@/account/account.service';
import type { FedifyContextFactory } from '@/activitypub/fedify-context.factory';
import { error, getValue, isError, ok } from '@/core/result';
import type { ModerationService } from '@/moderation/moderation.service';
import type { Post } from '@/post/post.entity';
import type { KnexPostRepository } from '@/post/post.repository.knex';
import {
    MAX_FETCHED_ANCESTORS,
    MAX_TAGS_PER_POST,
    PostService,
} from '@/post/post.service';
import type { ImageStorageService } from '@/storage/image-storage.service';

vi.mock('@fedify/vocab', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@fedify/vocab')>()),
    lookupObject: vi.fn(),
}));

describe('PostService', () => {
    describe('remote post import', () => {
        const objectId = new URL('https://posts.example.invalid/notes/1');
        const authorId = new URL('/users/author', objectId);

        function setup(
            apId: URL,
            isInternal: boolean,
            noteId?: URL,
            note = new Note({
                id: noteId,
                attribution: apId,
                to: PUBLIC_COLLECTION,
            }),
        ) {
            const repository = {
                getByApId: vi.fn().mockResolvedValue(null),
                save: vi.fn(),
            };
            const author = { apId, isInternal };
            const accounts = {
                getByApId: vi.fn().mockResolvedValue(author),
                ensureByApId: vi.fn().mockResolvedValue(error('not-found')),
            };
            const contextFactory = {
                getFedifyContext: () => ({
                    getDocumentLoader: vi.fn(),
                    data: { logger: { error: vi.fn() } },
                }),
            };
            vi.mocked(lookupObject).mockResolvedValueOnce(note);
            const service = new PostService(
                repository as unknown as KnexPostRepository,
                accounts as unknown as AccountService,
                contextFactory as unknown as FedifyContextFactory,
                {} as ImageStorageService,
                {} as ModerationService,
                { debug: vi.fn() } as unknown as Logger,
            );

            return { service, repository, accounts, author };
        }

        it.each([
            ['internal author on the same origin', authorId, true],
            [
                'external author on a different origin',
                new URL('https://posts.example.invalid:8443/users/author'),
                false,
            ],
        ] as const)(
            'does not save a post for an %s',
            async (_label, apId, isInternal) => {
                const { service, repository } = setup(
                    apId,
                    isInternal,
                    objectId,
                );

                const result = await service.getByApId(objectId);

                expect(repository.save).not.toHaveBeenCalled();
                expect(result).toEqual(error('missing-author'));
            },
        );

        it('does not import a post without an object ID', async () => {
            const { service, repository, accounts } = setup(authorId, false);

            const result = await service.getByApId(objectId);

            expect(repository.save).not.toHaveBeenCalled();
            expect(accounts.getByApId).not.toHaveBeenCalled();
            expect(result).toEqual(error('not-a-post'));
        });

        it('saves an external post under its object ID, not the lookup URL', async () => {
            const { service, repository, author } = setup(
                authorId,
                false,
                objectId,
            );
            const lookupUrl = new URL('/lookup/1', objectId);

            const result = await service.getByApId(lookupUrl);
            if (isError(result)) {
                throw new Error('Expected the external post to be imported');
            }
            const post = getValue(result);

            expect(post.apId).toEqual(objectId);
            expect(post.author).toBe(author);
            expect(repository.save).toHaveBeenCalledExactlyOnceWith(post);
        });

        it('looks up a repeated mention once', async () => {
            const href = new URL('https://accounts.example.invalid/users/1');
            const { service, accounts } = setup(
                authorId,
                false,
                objectId,
                new Note({
                    id: objectId,
                    attribution: authorId,
                    to: PUBLIC_COLLECTION,
                    tags: Array.from(
                        { length: 3 },
                        () => new Mention({ href, name: '@1' }),
                    ),
                }),
            );

            await service.getByApId(objectId);

            expect(accounts.ensureByApId).toHaveBeenCalledExactlyOnceWith(href);
        });

        it('looks up a limited number of mentions', async () => {
            const { service, accounts } = setup(
                authorId,
                false,
                objectId,
                new Note({
                    id: objectId,
                    attribution: authorId,
                    to: PUBLIC_COLLECTION,
                    tags: Array.from(
                        { length: MAX_TAGS_PER_POST + 10 },
                        (_, i) =>
                            new Mention({
                                href: new URL(
                                    `https://accounts.example.invalid/users/${i}`,
                                ),
                                name: `@${i}`,
                            }),
                    ),
                }),
            );

            await service.getByApId(objectId);

            expect(accounts.ensureByApId).toHaveBeenCalledTimes(
                MAX_TAGS_PER_POST,
            );
        });

        it.each([
            ['no ancestor is stored', null],
            ['an ancestor past the limit is stored', 1000],
        ] as const)(
            'fetches a limited number of ancestors when %s',
            async (_label, storedAncestorId) => {
                const noteId = (n: number) =>
                    new URL(`https://posts.example.invalid/notes/${n}`);
                const storedAncestorApId = noteId(MAX_FETCHED_ANCESTORS + 1);
                const { service, repository } = setup(authorId, false);

                vi.mocked(lookupObject)
                    .mockReset()
                    .mockImplementation(async (id) => {
                        const n = Number(id.toString().split('/').pop());

                        return new Note({
                            id: noteId(n),
                            attribution: authorId,
                            to: PUBLIC_COLLECTION,
                            replyTarget: n < 100 ? noteId(n + 1) : null,
                        });
                    });
                repository.getByApId.mockImplementation(async (id: URL) =>
                    storedAncestorId !== null &&
                    id.href === storedAncestorApId.href
                        ? { id: storedAncestorId, threadRoot: null }
                        : null,
                );
                const saved: Post[] = [];
                repository.save.mockImplementation(async (post: Post) => {
                    saved.push(post);
                    Object.assign(post, { id: saved.length });
                });

                const result = await service.getByApId(noteId(0));
                if (isError(result)) {
                    throw new Error('Expected the reply to be imported');
                }

                expect(lookupObject).toHaveBeenCalledTimes(
                    MAX_FETCHED_ANCESTORS + 1,
                );
                expect(saved.map((post) => post.apId)).toEqual(
                    Array.from({ length: MAX_FETCHED_ANCESTORS + 1 }, (_, i) =>
                        noteId(MAX_FETCHED_ANCESTORS - i),
                    ),
                );
                expect(saved[0].inReplyTo).toBe(storedAncestorId);
                expect(getValue(result).inReplyTo).toBe(
                    saved[MAX_FETCHED_ANCESTORS - 1].id,
                );
            },
        );

        it('does not fetch tags that are not embedded in the post', async () => {
            const documentLoader = vi.fn();
            const { service, accounts } = setup(
                authorId,
                false,
                objectId,
                await Note.fromJsonLd(
                    {
                        '@context': 'https://www.w3.org/ns/activitystreams',
                        id: objectId.href,
                        type: 'Note',
                        attributedTo: authorId.href,
                        to: PUBLIC_COLLECTION.href,
                        tag: [
                            'https://tags.example.invalid/1',
                            {
                                type: 'Mention',
                                id: 'https://tags.example.invalid/2',
                                href: 'https://accounts.example.invalid/users/2',
                                name: '@2',
                            },
                        ],
                    },
                    { documentLoader },
                ),
            );

            await service.getByApId(objectId);

            expect(documentLoader).not.toHaveBeenCalled();
            expect(accounts.ensureByApId).not.toHaveBeenCalled();
        });

        it('does not fetch attachments that are not embedded in the post', async () => {
            const documentLoader = vi.fn();
            const { service } = setup(
                authorId,
                false,
                objectId,
                await Note.fromJsonLd(
                    {
                        '@context': 'https://www.w3.org/ns/activitystreams',
                        id: objectId.href,
                        type: 'Note',
                        attributedTo: authorId.href,
                        to: PUBLIC_COLLECTION.href,
                        attachment: [
                            'https://attachments.example.invalid/1',
                            {
                                type: 'Image',
                                id: 'https://attachments.example.invalid/2',
                                url: 'https://attachments.example.invalid/2.png',
                            },
                            {
                                type: 'Image',
                                mediaType: 'image/png',
                                url: 'https://posts.example.invalid/1.png',
                            },
                        ],
                    },
                    { documentLoader },
                ),
            );

            const result = await service.getByApId(objectId);
            if (isError(result)) {
                throw new Error('Expected the external post to be imported');
            }

            expect(documentLoader).not.toHaveBeenCalled();
            expect(getValue(result).attachments).toEqual([
                {
                    type: 'Image',
                    mediaType: 'image/png',
                    name: undefined,
                    url: new URL('https://posts.example.invalid/1.png'),
                },
            ]);
        });

        it.each([
            ['to', { to: PUBLIC_COLLECTION }],
            [
                'cc',
                {
                    to: new URL('/users/author/followers', objectId),
                    cc: PUBLIC_COLLECTION,
                },
            ],
        ] as const)(
            'saves a post addressed to the public in %s',
            async (_label, addressing) => {
                const { service, repository } = setup(
                    authorId,
                    false,
                    objectId,
                    new Note({
                        id: objectId,
                        attribution: authorId,
                        ...addressing,
                    }),
                );

                const result = await service.getByApId(objectId);

                expect(isError(result)).toBe(false);
                expect(repository.save).toHaveBeenCalledOnce();
            },
        );

        it.each([
            ['followers', { to: new URL('/users/author/followers', objectId) }],
            [
                'a mentioned account',
                {
                    to: new URL('https://accounts.example.invalid/users/1'),
                    cc: new URL('/users/author/followers', objectId),
                },
            ],
            ['nobody', {}],
        ] as const)(
            'does not save a post addressed to %s',
            async (_label, addressing) => {
                const { service, repository } = setup(
                    authorId,
                    false,
                    objectId,
                    new Note({
                        id: objectId,
                        attribution: authorId,
                        ...addressing,
                    }),
                );

                const result = await service.getByApId(objectId);

                expect(repository.save).not.toHaveBeenCalled();
                expect(result).toEqual(error('not-a-post'));
            },
        );

        it('saves a public reply without a parent that is not public', async () => {
            const parentId = new URL('/notes/parent', objectId);
            const { service, repository } = setup(authorId, false);

            vi.mocked(lookupObject)
                .mockReset()
                .mockImplementation(async (id) =>
                    id.toString() === parentId.href
                        ? new Note({
                              id: parentId,
                              attribution: authorId,
                              to: new URL('/users/author/followers', objectId),
                          })
                        : new Note({
                              id: objectId,
                              attribution: authorId,
                              to: PUBLIC_COLLECTION,
                              replyTarget: parentId,
                          }),
                );

            const result = await service.getByApId(objectId);
            if (isError(result)) {
                throw new Error('Expected the reply to be imported');
            }

            expect(getValue(result).inReplyTo).toBeNull();
            expect(repository.save).toHaveBeenCalledExactlyOnceWith(
                getValue(result),
            );
        });
    });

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
