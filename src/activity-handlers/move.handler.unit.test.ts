import { beforeEach, describe, expect, it, vi } from 'vitest';

import { Follow, lookupObject, Move, Person, Undo } from '@fedify/vocab';

import type { Account } from '@/account/account.entity';
import type { AccountService } from '@/account/account.service';
import type { FedifyContext } from '@/app';
import { error, ok } from '@/core/result';
import type { ModerationService } from '@/moderation/moderation.service';
import {
    createTestExternalAccount,
    createTestInternalAccount,
} from '@/test/account-entity-test-helpers';
import { MoveHandler } from './move.handler';

vi.mock('@fedify/vocab', async (importOriginal) => {
    const original = await importOriginal<typeof import('@fedify/vocab')>();

    return {
        ...original,
        lookupObject: vi.fn(),
    };
});

describe('MoveHandler', () => {
    let handler: MoveHandler;
    let accountService: {
        getAccountByApId: ReturnType<typeof vi.fn>;
        getAccountById: ReturnType<typeof vi.fn>;
        ensureByApId: ReturnType<typeof vi.fn>;
        getInternalFollowerAccounts: ReturnType<typeof vi.fn>;
        checkIfAccountIsFollowing: ReturnType<typeof vi.fn>;
        unfollowAccount: ReturnType<typeof vi.fn>;
        migrateFollow: ReturnType<typeof vi.fn>;
    };
    let moderationService: {
        canFollowAccount: ReturnType<typeof vi.fn>;
    };
    let ctx: FedifyContext;
    let globaldb: {
        set: ReturnType<typeof vi.fn>;
    };
    let sourceAccount: Account;
    let targetAccount: Account;
    let followerAccount: Account;
    let sourceActor: Person;
    let targetActor: Person;

    beforeEach(async () => {
        globaldb = {
            set: vi.fn(),
        };

        ctx = {
            data: {
                globaldb,
                logger: {
                    debug: vi.fn(),
                    warn: vi.fn(),
                },
            },
            getObjectUri: vi.fn((klass, data) => {
                return new URL(
                    `https://ghost.example/.ghost/activitypub/${klass.name.toLowerCase()}/${data.id}`,
                );
            }),
            getDocumentLoader: vi.fn().mockResolvedValue({}),
            sendActivity: vi.fn(),
        } as unknown as FedifyContext;

        accountService = {
            getAccountByApId: vi.fn(),
            getAccountById: vi.fn(),
            ensureByApId: vi.fn(),
            getInternalFollowerAccounts: vi.fn(),
            checkIfAccountIsFollowing: vi.fn(),
            unfollowAccount: vi.fn(),
            migrateFollow: vi.fn(),
        };

        moderationService = {
            canFollowAccount: vi.fn().mockResolvedValue(true),
        };

        handler = new MoveHandler(
            accountService as unknown as AccountService,
            moderationService as unknown as ModerationService,
        );

        followerAccount = await createTestInternalAccount(1, {
            host: new URL('https://ghost.example'),
            username: 'index',
            name: 'Ghost',
            bio: null,
            url: null,
            avatarUrl: null,
            bannerImageUrl: null,
            customFields: null,
        });

        sourceAccount = await createTestExternalAccount(2, {
            username: 'old',
            name: 'Old account',
            bio: null,
            url: null,
            avatarUrl: null,
            bannerImageUrl: null,
            customFields: null,
            apId: new URL('https://mastodon.example/users/old'),
            apFollowers: null,
            apInbox: new URL('https://mastodon.example/users/old/inbox'),
        });

        targetAccount = await createTestExternalAccount(3, {
            username: 'new',
            name: 'New account',
            bio: null,
            url: null,
            avatarUrl: null,
            bannerImageUrl: null,
            customFields: null,
            apId: new URL('https://mastodon.example/users/new'),
            apFollowers: null,
            apInbox: new URL('https://mastodon.example/users/new/inbox'),
        });

        sourceActor = new Person({
            id: sourceAccount.apId,
            inbox: sourceAccount.apInbox,
            preferredUsername: sourceAccount.username,
        });

        targetActor = new Person({
            id: targetAccount.apId,
            inbox: targetAccount.apInbox,
            preferredUsername: targetAccount.username,
            aliases: [sourceAccount.apId],
        });

        vi.mocked(lookupObject).mockResolvedValue(targetActor);
        accountService.getAccountByApId.mockResolvedValue({
            id: sourceAccount.id,
        });
        accountService.getAccountById.mockResolvedValue(sourceAccount);
        accountService.ensureByApId.mockResolvedValue(ok(targetAccount));
        accountService.getInternalFollowerAccounts.mockResolvedValue([
            followerAccount,
        ]);
        accountService.checkIfAccountIsFollowing.mockResolvedValue(false);
    });

    function createMove(
        overrides: Partial<ConstructorParameters<typeof Move>[0]> = {},
    ) {
        return new Move({
            id: new URL('https://mastodon.example/users/old#moves/1'),
            actor: sourceActor,
            object: sourceActor,
            target: targetActor,
            ...overrides,
        });
    }

    it('ignores Move activities with missing required ids', async () => {
        for (const move of [
            { id: null },
            { id: createMove().id, actorId: null },
            {
                id: createMove().id,
                actorId: sourceAccount.apId,
                objectId: null,
            },
            {
                id: createMove().id,
                actorId: sourceAccount.apId,
                objectId: sourceAccount.apId,
                targetId: null,
            },
        ]) {
            await handler.handle(ctx, move as unknown as Move);
        }

        expect(accountService.getAccountByApId).not.toHaveBeenCalled();
        expect(ctx.sendActivity).not.toHaveBeenCalled();
    });

    it('ignores Move activities where actor and object differ', async () => {
        await handler.handle(
            ctx,
            createMove({
                object: new URL('https://mastodon.example/users/someone-else'),
            }),
        );

        expect(accountService.getAccountByApId).not.toHaveBeenCalled();
        expect(ctx.sendActivity).not.toHaveBeenCalled();
    });

    it('ignores Move activities when the source account is not known locally', async () => {
        accountService.getAccountByApId.mockResolvedValue(null);

        await handler.handle(ctx, createMove());

        expect(accountService.ensureByApId).not.toHaveBeenCalled();
        expect(ctx.sendActivity).not.toHaveBeenCalled();
    });

    it('ignores Move activities when the target lookup fails', async () => {
        vi.mocked(lookupObject).mockRejectedValue(new Error('lookup failed'));

        await handler.handle(ctx, createMove());

        expect(accountService.ensureByApId).not.toHaveBeenCalled();
        expect(ctx.sendActivity).not.toHaveBeenCalled();
    });

    it('ignores Move activities when the target account lookup fails', async () => {
        accountService.ensureByApId.mockResolvedValue(error('network-failure'));

        await handler.handle(ctx, createMove());

        expect(
            accountService.getInternalFollowerAccounts,
        ).not.toHaveBeenCalled();
        expect(ctx.sendActivity).not.toHaveBeenCalled();
    });

    it('ignores Move activities when the target is not an actor', async () => {
        vi.mocked(lookupObject).mockResolvedValue({
            id: targetAccount.apId,
        } as never);

        await handler.handle(ctx, {
            id: createMove().id,
            actorId: sourceAccount.apId,
            objectId: sourceAccount.apId,
            targetId: targetAccount.apId,
        } as unknown as Move);

        expect(accountService.ensureByApId).not.toHaveBeenCalled();
        expect(ctx.sendActivity).not.toHaveBeenCalled();
    });

    it('ignores Move activities when the target does not alias the source', async () => {
        targetActor = new Person({
            id: targetAccount.apId,
            inbox: targetAccount.apInbox,
            preferredUsername: targetAccount.username,
        });
        vi.mocked(lookupObject).mockResolvedValue(targetActor);

        await handler.handle(ctx, createMove({ target: targetActor }));

        expect(accountService.ensureByApId).not.toHaveBeenCalled();
        expect(ctx.sendActivity).not.toHaveBeenCalled();
    });

    it('ignores Move activities when the target matches the source', async () => {
        await handler.handle(
            ctx,
            createMove({
                target: sourceActor,
            }),
        );

        expect(accountService.getAccountByApId).not.toHaveBeenCalled();
        expect(ctx.sendActivity).not.toHaveBeenCalled();
    });

    it('ignores Move activities when there are no internal followers', async () => {
        accountService.getInternalFollowerAccounts.mockResolvedValue([]);

        await handler.handle(ctx, createMove());

        expect(accountService.unfollowAccount).not.toHaveBeenCalled();
        expect(accountService.migrateFollow).not.toHaveBeenCalled();
        expect(ctx.sendActivity).not.toHaveBeenCalled();
    });

    it('ignores followers that cannot interact with the target account', async () => {
        moderationService.canFollowAccount.mockResolvedValue(false);

        await handler.handle(ctx, createMove());

        expect(accountService.unfollowAccount).not.toHaveBeenCalled();
        expect(accountService.migrateFollow).not.toHaveBeenCalled();
        expect(ctx.sendActivity).not.toHaveBeenCalled();
    });

    it('unfollows the old account when already following the target', async () => {
        accountService.checkIfAccountIsFollowing.mockResolvedValue(true);

        await handler.handle(ctx, createMove());

        expect(ctx.sendActivity).toHaveBeenCalledOnce();
        expect(ctx.sendActivity).toHaveBeenCalledWith(
            { username: followerAccount.username },
            expect.objectContaining({ id: sourceAccount.apId }),
            expect.any(Undo),
        );

        expect(accountService.unfollowAccount).toHaveBeenCalledOnce();
        expect(accountService.unfollowAccount).toHaveBeenCalledWith(
            followerAccount,
            sourceAccount,
        );
        expect(accountService.migrateFollow).not.toHaveBeenCalled();
    });

    it('follows the target and unfollows the old account for a valid Move', async () => {
        await handler.handle(ctx, createMove());

        expect(ctx.sendActivity).toHaveBeenCalledTimes(2);
        expect(ctx.sendActivity).toHaveBeenNthCalledWith(
            1,
            { username: followerAccount.username },
            targetActor,
            expect.any(Follow),
        );
        expect(ctx.sendActivity).toHaveBeenNthCalledWith(
            2,
            { username: followerAccount.username },
            expect.objectContaining({ id: sourceAccount.apId }),
            expect.any(Undo),
        );

        expect(accountService.migrateFollow).toHaveBeenCalledOnce();
        expect(accountService.migrateFollow).toHaveBeenCalledWith(
            followerAccount,
            sourceAccount,
            targetAccount,
        );
        expect(accountService.unfollowAccount).not.toHaveBeenCalled();
        expect(globaldb.set).toHaveBeenCalledWith(
            [createMove().id!.href],
            expect.any(Object),
        );
    });

    it('migrates followers without federating Follow or Undo for Ghost→Ghost', async () => {
        sourceAccount = await createTestInternalAccount(2, {
            host: new URL('https://old.ghost.example'),
            username: 'index',
            name: 'Old Ghost',
            bio: null,
            url: null,
            avatarUrl: null,
            bannerImageUrl: null,
            customFields: null,
        });
        targetAccount = await createTestInternalAccount(3, {
            host: new URL('https://new.ghost.example'),
            username: 'index',
            name: 'New Ghost',
            bio: null,
            url: null,
            avatarUrl: null,
            bannerImageUrl: null,
            customFields: null,
        });
        sourceActor = new Person({
            id: sourceAccount.apId,
            inbox: sourceAccount.apInbox,
            preferredUsername: sourceAccount.username,
        });
        targetActor = new Person({
            id: targetAccount.apId,
            inbox: targetAccount.apInbox,
            preferredUsername: targetAccount.username,
            aliases: [sourceAccount.apId],
        });
        vi.mocked(lookupObject).mockResolvedValue(targetActor);
        accountService.getAccountByApId.mockResolvedValue({
            id: sourceAccount.id,
        });
        accountService.getAccountById.mockResolvedValue(sourceAccount);
        accountService.ensureByApId.mockResolvedValue(ok(targetAccount));

        await handler.handle(ctx, createMove());

        expect(accountService.migrateFollow).toHaveBeenCalledOnce();
        expect(accountService.migrateFollow).toHaveBeenCalledWith(
            followerAccount,
            sourceAccount,
            targetAccount,
        );
        expect(ctx.sendActivity).not.toHaveBeenCalled();
    });

    it('skips Follow federation when the Move target is internal', async () => {
        targetAccount = await createTestInternalAccount(3, {
            host: new URL('https://ghost.example'),
            username: 'index',
            name: 'Ghost',
            bio: null,
            url: null,
            avatarUrl: null,
            bannerImageUrl: null,
            customFields: null,
        });
        targetActor = new Person({
            id: targetAccount.apId,
            inbox: targetAccount.apInbox,
            preferredUsername: targetAccount.username,
            aliases: [sourceAccount.apId],
        });
        vi.mocked(lookupObject).mockResolvedValue(targetActor);
        accountService.ensureByApId.mockResolvedValue(ok(targetAccount));

        await handler.handle(ctx, createMove());

        expect(accountService.migrateFollow).toHaveBeenCalledOnce();
        expect(ctx.sendActivity).toHaveBeenCalledOnce();
        expect(ctx.sendActivity).toHaveBeenCalledWith(
            { username: followerAccount.username },
            expect.objectContaining({ id: sourceAccount.apId }),
            expect.any(Undo),
        );
    });

    it('skips Undo federation when the Move source is internal', async () => {
        sourceAccount = await createTestInternalAccount(2, {
            host: new URL('https://ghost.example'),
            username: 'index',
            name: 'Ghost',
            bio: null,
            url: null,
            avatarUrl: null,
            bannerImageUrl: null,
            customFields: null,
        });
        sourceActor = new Person({
            id: sourceAccount.apId,
            inbox: sourceAccount.apInbox,
            preferredUsername: sourceAccount.username,
        });
        targetActor = new Person({
            id: targetAccount.apId,
            inbox: targetAccount.apInbox,
            preferredUsername: targetAccount.username,
            aliases: [sourceAccount.apId],
        });
        vi.mocked(lookupObject).mockResolvedValue(targetActor);
        accountService.getAccountByApId.mockResolvedValue({
            id: sourceAccount.id,
        });
        accountService.getAccountById.mockResolvedValue(sourceAccount);

        await handler.handle(ctx, createMove());

        expect(accountService.migrateFollow).toHaveBeenCalledOnce();
        expect(ctx.sendActivity).toHaveBeenCalledOnce();
        expect(ctx.sendActivity).toHaveBeenCalledWith(
            { username: followerAccount.username },
            targetActor,
            expect.any(Follow),
        );
    });

    it('keeps the old follow when sending the target Follow fails', async () => {
        vi.mocked(ctx.sendActivity).mockRejectedValueOnce(
            new Error('send failed'),
        );

        await handler.handle(ctx, createMove());

        expect(accountService.unfollowAccount).not.toHaveBeenCalled();
        expect(accountService.migrateFollow).not.toHaveBeenCalled();
    });

    it('continues migrating later followers when one follower fails', async () => {
        const secondFollower = await createTestInternalAccount(4, {
            host: new URL('https://second.example'),
            username: 'index',
            name: 'Second',
            bio: null,
            url: null,
            avatarUrl: null,
            bannerImageUrl: null,
            customFields: null,
        });

        accountService.getInternalFollowerAccounts.mockResolvedValue([
            followerAccount,
            secondFollower,
        ]);
        vi.mocked(ctx.sendActivity)
            .mockRejectedValueOnce(new Error('send failed'))
            .mockResolvedValue(undefined);

        await handler.handle(ctx, createMove());

        expect(accountService.migrateFollow).toHaveBeenCalledOnce();
        expect(accountService.migrateFollow).toHaveBeenCalledWith(
            secondFollower,
            sourceAccount,
            targetAccount,
        );
        expect(accountService.unfollowAccount).not.toHaveBeenCalled();
    });

    describe('when the target id resolves to a different account', () => {
        let otherAccount: Account;

        beforeEach(async () => {
            otherAccount = await createTestInternalAccount(4, {
                host: new URL('https://victim.example'),
                username: 'index',
                name: 'Victim',
                bio: null,
                url: null,
                avatarUrl: null,
                bannerImageUrl: null,
                customFields: null,
            });
            // Simulates ensureByApId fetching the target and finding another
            // actor's document: only a non-exact lookup follows it
            accountService.ensureByApId.mockImplementation(
                async (_apId: URL, options?: { exact?: boolean }) =>
                    options?.exact ? error('invalid-data') : ok(otherAccount),
            );
        });

        it('does not migrate followers on an inbound Move', async () => {
            await handler.handle(ctx, createMove());

            expect(accountService.ensureByApId).toHaveBeenCalledWith(
                targetAccount.apId,
                { exact: true },
            );
            expect(accountService.migrateFollow).not.toHaveBeenCalled();
            expect(accountService.unfollowAccount).not.toHaveBeenCalled();
            expect(ctx.sendActivity).not.toHaveBeenCalled();
        });

        it('does not migrate followers on an outbound Move', async () => {
            await expect(
                handler.migrateInternalFollowers(
                    ctx,
                    sourceAccount,
                    targetActor,
                ),
            ).rejects.toThrow('Move target account not found');

            expect(accountService.ensureByApId).toHaveBeenCalledWith(
                targetAccount.apId,
                { exact: true },
            );
            expect(accountService.migrateFollow).not.toHaveBeenCalled();
            expect(accountService.unfollowAccount).not.toHaveBeenCalled();
        });
    });

    it('migrateInternalFollowers throws when ensureByApId fails', async () => {
        accountService.ensureByApId.mockResolvedValue(error('network-failure'));

        await expect(
            handler.migrateInternalFollowers(ctx, sourceAccount, targetActor),
        ).rejects.toThrow('Move target account not found');
        expect(accountService.migrateFollow).not.toHaveBeenCalled();
    });

    it('migrateInternalFollowers propagates follower migration failures', async () => {
        sourceAccount = await createTestInternalAccount(2, {
            host: new URL('https://ghost.example'),
            username: 'index',
            name: 'Ghost',
            bio: null,
            url: null,
            avatarUrl: null,
            bannerImageUrl: null,
            customFields: null,
        });
        accountService.migrateFollow.mockRejectedValue(
            new Error('database unavailable'),
        );

        await expect(
            handler.migrateInternalFollowers(ctx, sourceAccount, targetActor),
        ).rejects.toThrow('database unavailable');
    });

    it('migrateInternalFollowers migrates followers for an outbound Ghost→Ghost move', async () => {
        sourceAccount = await createTestInternalAccount(2, {
            host: new URL('https://old.ghost.example'),
            username: 'index',
            name: 'Old Ghost',
            bio: null,
            url: null,
            avatarUrl: null,
            bannerImageUrl: null,
            customFields: null,
        });
        targetAccount = await createTestInternalAccount(3, {
            host: new URL('https://new.ghost.example'),
            username: 'index',
            name: 'New Ghost',
            bio: null,
            url: null,
            avatarUrl: null,
            bannerImageUrl: null,
            customFields: null,
        });
        targetActor = new Person({
            id: targetAccount.apId,
            inbox: targetAccount.apInbox,
            preferredUsername: targetAccount.username,
            aliases: [sourceAccount.apId],
        });
        accountService.ensureByApId.mockResolvedValue(ok(targetAccount));

        await handler.migrateInternalFollowers(ctx, sourceAccount, targetActor);

        expect(accountService.migrateFollow).toHaveBeenCalledOnce();
        expect(accountService.migrateFollow).toHaveBeenCalledWith(
            followerAccount,
            sourceAccount,
            targetAccount,
        );
        expect(ctx.sendActivity).not.toHaveBeenCalled();
    });

    it('ignores embedded target aliases when authoritative target does not alias the source', async () => {
        const embeddedTarget = new Person({
            id: targetAccount.apId,
            inbox: targetAccount.apInbox,
            preferredUsername: targetAccount.username,
            aliases: [sourceAccount.apId],
        });
        const fetchedTarget = new Person({
            id: targetAccount.apId,
            inbox: targetAccount.apInbox,
            preferredUsername: targetAccount.username,
        });
        vi.mocked(lookupObject).mockResolvedValue(fetchedTarget);

        await handler.handle(ctx, createMove({ target: embeddedTarget }));

        expect(accountService.ensureByApId).not.toHaveBeenCalled();
        expect(accountService.unfollowAccount).not.toHaveBeenCalled();
        expect(accountService.migrateFollow).not.toHaveBeenCalled();
    });
});
