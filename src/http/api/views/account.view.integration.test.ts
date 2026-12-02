import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { Person } from '@fedify/vocab';
import type { Logger } from '@logtape/logtape';
import type { Knex } from 'knex';

import type { FedifyContextFactory } from '@/activitypub/fedify-context.factory';
import type { FedifyContext } from '@/app';
import { AsyncEvents } from '@/core/events';
import { error, ok } from '@/core/result';
import type { AccountDTO, AccountDTOWithBluesky } from '@/http/api/types';
import { AccountView } from '@/http/api/views/account.view';
import { lookupActorProfile, lookupObject } from '@/lookup-helpers';
import { Audience, Post, PostType } from '@/post/post.entity';
import { KnexPostRepository } from '@/post/post.repository.knex';
import { createTestDb } from '@/test/db';
import { createFixtureManager, type FixtureManager } from '@/test/fixtures';

vi.mock('@/lookup-helpers', () => ({
    lookupActorProfile: vi.fn(),
    lookupObject: vi.fn(),
}));

describe('AccountView', () => {
    let db: Knex;
    let postRepository: KnexPostRepository;
    let accountView: AccountView;
    const fedifyContext = {
        data: {
            logger: {
                info: vi.fn(),
                error: vi.fn(),
                warn: vi.fn(),
            },
        },
    } as unknown as FedifyContext;
    let fixtureManager: FixtureManager;

    beforeAll(async () => {
        db = await createTestDb();

        const events = new AsyncEvents();

        const fedifyContextFactory = {
            getFedifyContext: vi.fn(() => fedifyContext),
        } as unknown as FedifyContextFactory;

        const logger = {
            info: vi.fn(),
        } as unknown as Logger;

        postRepository = new KnexPostRepository(db, events, logger);

        accountView = new AccountView(db, fedifyContextFactory, []);

        fixtureManager = createFixtureManager(db);
    });

    beforeEach(async () => {
        await fixtureManager.reset();

        vi.restoreAllMocks();
    });

    describe('viewById', () => {
        it('should be able to view an internal account by its ID', async () => {
            const [account] = await fixtureManager.createInternalAccount();

            const view = await accountView.viewById(account.id!);

            expect(view).not.toBeNull();
            expect(view!.id).toBe(account.id);
            expect(view!.apId).toBe(account.apId.toString());
            expect(view!.name).toBe(account.name);
            expect(view!.handle).toBe(
                `@${account.username}@${account.apId.host}`,
            );
            expect(view!.avatarUrl).toBe(
                account.avatarUrl ? account.avatarUrl.toString() : null,
            );
            expect(view!.bannerImageUrl).toBe(
                account.bannerImageUrl
                    ? account.bannerImageUrl.toString()
                    : null,
            );
            expect(view!.bio).toBe(account.bio);
            expect(view!.url).toBe(account.url.toString());
            expect(view!.followerCount).toBe(0);
            expect(view!.followingCount).toBe(0);
            expect(view!.postCount).toBe(0);
            expect(view!.likedCount).toBe(0);
            expect(view!.followedByMe).toBe(false);
            expect(view!.followsMe).toBe(false);
            expect(view!.blockedByMe).toBe(false);
            expect(view!.domainBlockedByMe).toBe(false);
            expect(view!.customFields).toEqual(account.customFields || {});
        });

        it('should sanitize HTML in bio field', async () => {
            const [account] = await fixtureManager.createInternalAccount();

            const bioWithHtml =
                '<p>Hello <strong>world</strong></p><script>alert("xss")</script><img src="x" onerror="alert(1)">';

            await db('accounts').where({ id: account.id }).update({
                bio: bioWithHtml,
            });

            const view = await accountView.viewById(account.id!);

            expect(view).not.toBeNull();
            expect(view!.bio).toContain('<p>');
            expect(view!.bio).toContain('<strong>');
            expect(view!.bio).not.toContain('alert("xss")');
            expect(view!.bio).not.toContain('onerror');
            expect(view!.bio).not.toContain('alert(1)');
        });

        it('should sanitize HTML in custom fields', async () => {
            const [account] = await fixtureManager.createInternalAccount();

            await db('accounts')
                .where({ id: account.id })
                .update({
                    custom_fields: JSON.stringify({
                        Website:
                            '<a href="https://example.com">example.com</a>',
                        Other: '<form action="/example" method="post"><input type="hidden" name="a" value="b"><button type="submit"></button></form>',
                    }),
                });

            const view = await accountView.viewById(account.id!);

            expect(view).not.toBeNull();
            expect(view!.customFields).toEqual({
                Website:
                    '<a href="https://example.com" rel="nofollow noopener noreferrer" target="_blank">example.com</a>',
            });
        });

        it('should not return a profile URL that is not http(s)', async () => {
            const [account] = await fixtureManager.createInternalAccount();

            await db('accounts').where({ id: account.id }).update({
                url: 'javascript:alert(1)',
            });

            const view = await accountView.viewById(account.id!);

            expect(view).not.toBeNull();
            expect(view!.url).toBeNull();
        });

        it('should not be able to view an external account by its ID', async () => {
            const account = await fixtureManager.createExternalAccount();

            const view = await accountView.viewById(account.id!);

            expect(view).toBeNull();
        });

        it('should return zero counts when includeCounts is false', async () => {
            const [account] = await fixtureManager.createInternalAccount();
            const [otherAccount] = await fixtureManager.createInternalAccount();

            const post = Post.createFromData(account, {
                type: PostType.Article,
                audience: Audience.Public,
            });

            post.addLike(account); // will cause likeCount to be 1

            await postRepository.save(post); // will cause postCount to be 1

            await fixtureManager.createFollow(otherAccount, account); // will cause followerCount to be 1
            await fixtureManager.createFollow(account, otherAccount); // will cause followingCount to be 1

            const view = await accountView.viewById(account.id!, {
                includeCounts: false,
            });

            expect(view).not.toBeNull();
            expect(view!.postCount).toBe(0);
            expect(view!.followerCount).toBe(0);
            expect(view!.followingCount).toBe(0);
            expect(view!.likedCount).toBe(0);
        });

        it('should include the number of posts for the account', async () => {
            const [account] = await fixtureManager.createInternalAccount();

            await postRepository.save(
                Post.createFromData(account, {
                    type: PostType.Article,
                    audience: Audience.Public,
                }),
            );

            const view = await accountView.viewById(account.id!, {
                includeCounts: true,
            });

            expect(view).not.toBeNull();
            expect(view!.postCount).toBe(1);
        });

        it('should include the number of liked posts for the account', async () => {
            const [account] = await fixtureManager.createInternalAccount();

            const post = Post.createFromData(account, {
                type: PostType.Article,
                audience: Audience.Public,
            });
            post.addLike(account);
            await postRepository.save(post);

            const view = await accountView.viewById(account.id!, {
                includeCounts: true,
            });

            expect(view).not.toBeNull();
            expect(view!.likedCount).toBe(1);
        });

        it('should include the number of reposts in the posts count for the account', async () => {
            const [account] = await fixtureManager.createInternalAccount();

            const post = Post.createFromData(account, {
                type: PostType.Article,
                audience: Audience.Public,
            });
            post.addRepost(account);
            await postRepository.save(post);

            const view = await accountView.viewById(account.id!, {
                includeCounts: true,
            });

            expect(view).not.toBeNull();
            expect(view!.postCount).toBe(2);
        });

        it('should include the number of followers for the account', async () => {
            const [siteAccount] = await fixtureManager.createInternalAccount();
            const [site2Account] = await fixtureManager.createInternalAccount();

            await fixtureManager.createFollow(site2Account, siteAccount);

            const view = await accountView.viewById(siteAccount.id!, {
                includeCounts: true,
            });

            expect(view).not.toBeNull();
            expect(view!.id).toBe(siteAccount.id);

            expect(view!.followerCount).toBe(1);
        });

        it('should include the number of following for the account', async () => {
            const [siteAccount] = await fixtureManager.createInternalAccount();
            const [site2Account] = await fixtureManager.createInternalAccount();

            await fixtureManager.createFollow(siteAccount, site2Account);

            const view = await accountView.viewById(siteAccount.id!, {
                includeCounts: true,
            });

            expect(view).not.toBeNull();
            expect(view!.id).toBe(siteAccount.id);

            expect(view!.followingCount).toBe(1);
        });

        it('should include the follow status for the request user', async () => {
            const [siteAccount] = await fixtureManager.createInternalAccount();
            const [requestUserAccount] =
                await fixtureManager.createInternalAccount();

            await fixtureManager.createFollow(siteAccount, requestUserAccount);

            const view = await accountView.viewById(siteAccount.id!, {
                requestUserAccount: requestUserAccount!,
                includeCounts: true,
            });

            expect(view).not.toBeNull();
            expect(view!.id).toBe(siteAccount.id);

            expect(view!.followsMe).toBe(true);
            expect(view!.followingCount).toBe(1);
        });

        it('should include the following status for the request user', async () => {
            const [siteAccount] = await fixtureManager.createInternalAccount();
            const [requestUserAccount] =
                await fixtureManager.createInternalAccount();

            await fixtureManager.createFollow(requestUserAccount, siteAccount);

            const view = await accountView.viewById(siteAccount.id!, {
                requestUserAccount: requestUserAccount!,
                includeCounts: true,
            });

            expect(view).not.toBeNull();
            expect(view!.id).toBe(siteAccount.id);

            expect(view!.followedByMe).toBe(true);
            expect(view!.followerCount).toBe(1);
        });

        it('should include the blocking status for the request user', async () => {
            const [[siteAccount], [requestUserAccount]] = await Promise.all([
                fixtureManager.createInternalAccount(),
                fixtureManager.createInternalAccount(),
            ]);

            await fixtureManager.createBlock(requestUserAccount, siteAccount);

            const view = await accountView.viewById(siteAccount.id!, {
                requestUserAccount: requestUserAccount!,
            });

            expect(view).not.toBeNull();
            expect(view!.id).toBe(siteAccount.id);

            expect(view!.blockedByMe).toBe(true);
        });

        it('should include the Bluesky integration data for the request user', async () => {
            const [siteAccount] = await fixtureManager.createInternalAccount();

            await fixtureManager.enableBlueskyIntegration(siteAccount);

            const view = (await accountView.viewById(siteAccount.id, {
                requestUserAccount: siteAccount,
            })) as AccountDTOWithBluesky;

            expect(view).not.toBeNull();
            expect(view!.id).toBe(siteAccount.id);

            expect(view!.blueskyEnabled).toBe(true);
            expect(view!.blueskyHandle).toBe(
                `@${siteAccount!.username}@bluesky`,
            );
            expect(view!.blueskyHandleConfirmed).toBe(true);
        });

        it('should not include the Bluesky integration data when the account is not for the request user', async () => {
            const [siteAccount] = await fixtureManager.createInternalAccount();
            const [requestUserAccount] =
                await fixtureManager.createInternalAccount();

            await fixtureManager.enableBlueskyIntegration(siteAccount);

            const view = (await accountView.viewById(siteAccount.id, {
                requestUserAccount: requestUserAccount,
            })) as AccountDTO;

            expect(view).not.toBeNull();
            expect(view!.id).toBe(siteAccount.id);

            expect('blueskyEnabled' in view!).toBe(false);
            expect('blueskyHandle' in view!).toBe(false);
            expect('blueskyHandleConfirmed' in view!).toBe(false);
        });

        it('should include the relay sharing setting for the request user when the server has relays', async () => {
            const [[enabledAccount], [disabledAccount]] = await Promise.all([
                fixtureManager.createInternalAccount(),
                fixtureManager.createInternalAccount(),
            ]);

            await db('relay_sharing_accounts').insert({
                account_id: enabledAccount.id,
            });

            const relayAccountView = new AccountView(
                db,
                {} as FedifyContextFactory,
                [
                    new URL('https://tags.pub/user/_____relay_____/inbox'),
                    new URL('https://tags.pub/relay/inbox'),
                    new URL('https://relay.example/inbox'),
                ],
            );

            const [enabledView, disabledView] = (await Promise.all([
                relayAccountView.viewById(enabledAccount.id, {
                    requestUserAccount: enabledAccount,
                }),
                relayAccountView.viewById(disabledAccount.id, {
                    requestUserAccount: disabledAccount,
                }),
            ])) as AccountDTOWithBluesky[];

            expect(enabledView.relaySharingEnabled).toBe(true);
            expect(enabledView.relayHosts).toEqual([
                'tags.pub',
                'relay.example',
            ]);
            expect(disabledView.relaySharingEnabled).toBe(false);
        });

        it('should not include the relay sharing setting when the server has no relays', async () => {
            const [siteAccount] = await fixtureManager.createInternalAccount();

            await db('relay_sharing_accounts').insert({
                account_id: siteAccount.id,
            });

            const view = (await accountView.viewById(siteAccount.id, {
                requestUserAccount: siteAccount,
            })) as AccountDTOWithBluesky;

            expect('relaySharingEnabled' in view).toBe(false);
            expect('relayHosts' in view).toBe(false);
        });
    });

    describe('viewByHandle', () => {
        it('should be able to view an account by its handle', async () => {
            const [account, site] =
                await fixtureManager.createInternalAccount();

            const handle = `@${account.username}@${site.host}`;
            const expectedApId = account.apId.toString();

            vi.mocked(lookupActorProfile).mockImplementation(
                async (_fedifyContext, _handle) => {
                    if (
                        _fedifyContext === fedifyContext &&
                        _handle === handle
                    ) {
                        return ok(new URL(expectedApId));
                    }

                    return error('no-links-found');
                },
            );

            const mockAccountView = { id: 123 } as unknown as AccountDTO;

            const spy = vi
                .spyOn(AccountView.prototype, 'viewByApId')
                .mockImplementation(async (apId) => {
                    if (apId === expectedApId) {
                        return Promise.resolve(mockAccountView);
                    }

                    return Promise.resolve(null);
                });

            const view = await accountView.viewByHandle(handle, {});

            expect(view).toBe(mockAccountView);
            expect(spy).toHaveBeenCalledWith(expectedApId, {});
        });

        it('should return null if the AP ID cannot be resolved for the handle', async () => {
            const [account, site] =
                await fixtureManager.createInternalAccount();

            const spy = vi.spyOn(AccountView.prototype, 'viewByApId');

            vi.mocked(lookupActorProfile).mockResolvedValue(
                error('no-links-found'),
            );

            const view = await accountView.viewByHandle(
                `@${account.username}@${site.host}`,
                {},
            );

            expect(view).toBeNull();
            expect(spy).not.toHaveBeenCalled();
        });
    });

    describe('viewByApId', () => {
        it('should be able to view an internal account by its AP ID', async () => {
            const [account] = await fixtureManager.createInternalAccount();

            const view = await accountView.viewByApId(account.apId.toString());

            expect(view).not.toBeNull();
            expect(view!.id).toBe(account.id);
            expect(view!.apId).toBe(account.apId.toString());
            expect(view!.name).toBe(account.name);
            expect(view!.handle).toBe(
                `@${account.username}@${account.apId.host}`,
            );
            expect(view!.avatarUrl).toBe(
                account.avatarUrl ? account.avatarUrl.toString() : null,
            );
            expect(view!.bannerImageUrl).toBe(
                account.bannerImageUrl
                    ? account.bannerImageUrl.toString()
                    : null,
            );
            expect(view!.bio).toBe(account.bio);
            expect(view!.url).toBe(account.url.toString());
            expect(view!.followerCount).toBe(0);
            expect(view!.followingCount).toBe(0);
            expect(view!.postCount).toBe(0);
            expect(view!.likedCount).toBe(0);
            expect(view!.followedByMe).toBe(false);
            expect(view!.followsMe).toBe(false);
            expect(view!.blockedByMe).toBe(false);
            expect(view!.domainBlockedByMe).toBe(false);
            expect(view!.customFields).toEqual(account.customFields || {});
        });

        it('should sanitize HTML in custom fields', async () => {
            const [account] = await fixtureManager.createInternalAccount();

            await db('accounts')
                .where({ id: account.id })
                .update({
                    custom_fields: JSON.stringify({
                        Website:
                            '<a href="https://example.com">example.com</a>',
                        Other: '<form action="/example" method="post"><input type="hidden" name="a" value="b"><button type="submit"></button></form>',
                    }),
                });

            const view = await accountView.viewByApId(account.apId.toString());

            expect(view).not.toBeNull();
            expect(view!.customFields).toEqual({
                Website:
                    '<a href="https://example.com" rel="nofollow noopener noreferrer" target="_blank">example.com</a>',
            });
        });

        it('should not return a profile URL that is not http(s)', async () => {
            const [account] = await fixtureManager.createInternalAccount();

            await db('accounts').where({ id: account.id }).update({
                url: 'javascript:alert(1)',
            });

            const view = await accountView.viewByApId(account.apId.toString());

            expect(view).not.toBeNull();
            expect(view!.url).toBeNull();
        });

        it('should include the number of posts for the account', async () => {
            const [account] = await fixtureManager.createInternalAccount();

            await postRepository.save(
                Post.createFromData(account, {
                    type: PostType.Article,
                    audience: Audience.Public,
                }),
            );

            const view = await accountView.viewByApId(account.apId.toString(), {
                includeCounts: true,
            });

            expect(view).not.toBeNull();
            expect(view!.postCount).toBe(1);
        });

        it('should include the number of liked posts for the account', async () => {
            const [account] = await fixtureManager.createInternalAccount();

            const post = Post.createFromData(account, {
                type: PostType.Article,
                audience: Audience.Public,
            });
            post.addLike(account);
            await postRepository.save(post);

            const view = await accountView.viewByApId(account.apId.toString(), {
                includeCounts: true,
            });

            expect(view).not.toBeNull();
            expect(view!.likedCount).toBe(1);
        });

        it('should include the number of reposts in the posts count for the account', async () => {
            const [account] = await fixtureManager.createInternalAccount();

            const post = Post.createFromData(account, {
                type: PostType.Article,
                audience: Audience.Public,
            });
            post.addRepost(account);
            await postRepository.save(post);

            const view = await accountView.viewByApId(account.apId.toString(), {
                includeCounts: true,
            });

            expect(view).not.toBeNull();
            expect(view!.postCount).toBe(2);
        });

        it('should include the number of followers for the account', async () => {
            const [siteAccount] = await fixtureManager.createInternalAccount();
            const [site2Account] = await fixtureManager.createInternalAccount();

            await fixtureManager.createFollow(site2Account, siteAccount);

            const view = await accountView.viewByApId(
                siteAccount.apId.toString(),
                { includeCounts: true },
            );

            expect(view).not.toBeNull();
            expect(view!.id).toBe(siteAccount.id);

            expect(view!.followerCount).toBe(1);
        });

        it('should include the number of following for the account', async () => {
            const [siteAccount] = await fixtureManager.createInternalAccount();
            const [site2Account] = await fixtureManager.createInternalAccount();

            await fixtureManager.createFollow(siteAccount, site2Account);

            const view = await accountView.viewByApId(
                siteAccount.apId.toString(),
                { includeCounts: true },
            );

            expect(view).not.toBeNull();
            expect(view!.id).toBe(siteAccount.id);

            expect(view!.followingCount).toBe(1);
        });

        it('should include the follow status for the request user', async () => {
            const [siteAccount] = await fixtureManager.createInternalAccount();
            const [requestUserAccount] =
                await fixtureManager.createInternalAccount();

            await fixtureManager.createFollow(siteAccount, requestUserAccount);

            const view = await accountView.viewByApId(
                siteAccount.apId.toString(),
                {
                    requestUserAccount: requestUserAccount!,
                    includeCounts: true,
                },
            );

            expect(view).not.toBeNull();
            expect(view!.id).toBe(siteAccount.id);

            expect(view!.followsMe).toBe(true);
            expect(view!.followingCount).toBe(1);
        });

        it('should include the following status for the request user', async () => {
            const [siteAccount] = await fixtureManager.createInternalAccount();
            const [requestUserAccount] =
                await fixtureManager.createInternalAccount();

            await fixtureManager.createFollow(requestUserAccount, siteAccount);

            const view = await accountView.viewByApId(
                siteAccount.apId.toString(),
                {
                    requestUserAccount: requestUserAccount!,
                    includeCounts: true,
                },
            );

            expect(view).not.toBeNull();
            expect(view!.id).toBe(siteAccount.id);

            expect(view!.followedByMe).toBe(true);
            expect(view!.followerCount).toBe(1);
        });

        it('should include the blocking status for the request user', async () => {
            const [[siteAccount], [requestUserAccount]] = await Promise.all([
                fixtureManager.createInternalAccount(),
                fixtureManager.createInternalAccount(),
            ]);

            await fixtureManager.createBlock(requestUserAccount, siteAccount);

            const view = await accountView.viewByApId(
                siteAccount.apId.toString(),
                { requestUserAccount: requestUserAccount! },
            );

            expect(view).not.toBeNull();
            expect(view!.id).toBe(siteAccount.id);

            expect(view!.blockedByMe).toBe(true);
        });

        it('should be able to view an external account by its AP ID', async () => {
            const account = await fixtureManager.createExternalAccount();

            const view = await accountView.viewByApId(account.apId.toString());

            expect(view).toBeNull();
        });

        it('should use the stored WebFinger host for a known remote account', async () => {
            const account = await fixtureManager.createExternalAccount(
                'https://john.onolan.org/',
            );

            await db('accounts')
                .where({ id: account.id })
                .update({ webfinger_host: 'onolan.org' });

            vi.mocked(lookupObject).mockResolvedValue(
                new Person({
                    id: account.apId,
                    preferredUsername: account.username,
                }),
            );

            const view = await accountView.viewByApId(account.apId.toString());

            expect(view!.handle).toBe(`@${account.username}@onolan.org`);
        });

        it('falls back to the actor host for an account we have never stored', async () => {
            const apId = new URL(
                'https://john.onolan.org/.ghost/activitypub/users/index',
            );

            vi.mocked(lookupObject).mockResolvedValue(
                new Person({
                    id: apId,
                    preferredUsername: 'john',
                }),
            );

            const view = await accountView.viewByApId(apId.toString());

            // Custom host waits for ingest / Update — no live WebFinger here
            expect(view!.handle).toBe('@john@john.onolan.org');
        });
    });
});
