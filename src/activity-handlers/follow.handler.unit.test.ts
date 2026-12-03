import { beforeEach, describe, expect, it, vi } from 'vitest';

import { Accept, type Activity, Follow, Reject } from '@fedify/vocab';

import type { Account } from '@/account/account.entity';
import type { AccountService } from '@/account/account.service';
import type { FedifyContext } from '@/app';
import { error, ok } from '@/core/result';
import type { ModerationService } from '@/moderation/moderation.service';
import { redirectingDocumentLoader } from '@/test/fedify-context-test-helpers';
import { FollowHandler } from './follow.handler';

describe('FollowHandler', () => {
    const ourApId = 'https://ghost.example/.ghost/activitypub/users/index';
    const aliceApId = 'https://remote.example/users/alice';
    const followApId = 'https://remote.example/follows/1';

    const followReference = {
        type: 'Follow',
        id: followApId,
        actor: aliceApId,
        object: ourApId,
    };

    let handler: FollowHandler;
    let mockAccountService: AccountService;
    let mockModerationService: ModerationService;
    let mockContext: FedifyContext;
    let sendActivity: ReturnType<typeof vi.fn>;
    let ourAccount: Account;
    let aliceAccount: Account;

    async function createFollow({ id = true } = {}) {
        return Follow.fromJsonLd({
            '@context': 'https://www.w3.org/ns/activitystreams',
            type: 'Follow',
            ...(id ? { id: followApId } : {}),
            actor: {
                type: 'Person',
                id: aliceApId,
                preferredUsername: 'alice',
                name: 'Alice',
                summary: 'Hello, I am Alice',
                inbox: 'https://remote.example/users/alice/inbox',
            },
            object: ourApId,
            to: ourApId,
            published: '2026-01-01T00:00:00Z',
        });
    }

    async function getSentActivity() {
        expect(sendActivity).toHaveBeenCalledTimes(1);

        const [sender, recipient, activity] = sendActivity.mock.calls[0] as [
            { identifier: string },
            { id: URL },
            Activity,
        ];

        return {
            sender,
            recipient,
            activity,
            json: (await activity.toJsonLd({ format: 'compact' })) as {
                actor: string;
                object: Record<string, unknown>;
            },
        };
    }

    function getStoredActivity(type: string) {
        return vi
            .mocked(mockContext.data.globaldb.set)
            .mock.calls.map(([, value]) => value as Record<string, unknown>)
            .find((value) => value.type === type);
    }

    beforeEach(() => {
        sendActivity = vi.fn();

        ourAccount = { id: 1, apId: new URL(ourApId) } as unknown as Account;
        aliceAccount = {
            id: 2,
            apId: new URL(aliceApId),
        } as unknown as Account;

        mockAccountService = {
            ensureByApId: vi.fn(async (apId: URL) =>
                ok(apId.href === ourApId ? ourAccount : aliceAccount),
            ),
            followAccount: vi.fn(),
        } as unknown as AccountService;

        mockModerationService = {
            canInteractWithAccount: vi.fn().mockResolvedValue(true),
        } as unknown as ModerationService;

        mockContext = {
            data: {
                logger: { debug: vi.fn() },
                globaldb: { set: vi.fn() },
            },
            parseUri: vi.fn().mockReturnValue({
                type: 'actor',
                identifier: 'index',
            }),
            getObjectUri: vi.fn(
                (cls: { name: string }, { id }: { id: string }) =>
                    new URL(
                        `https://ghost.example/.ghost/activitypub/${cls.name.toLowerCase()}/${id}`,
                    ),
            ),
            sendActivity,
        } as unknown as FedifyContext;

        handler = new FollowHandler(mockAccountService, mockModerationService);
    });

    describe('when the follow is allowed', () => {
        it('records the follow', async () => {
            await handler.handle(mockContext, await createFollow());

            expect(mockAccountService.followAccount).toHaveBeenCalledWith(
                aliceAccount,
                ourAccount,
            );
        });

        it('sends an Accept of the Follow to the follower', async () => {
            await handler.handle(mockContext, await createFollow());

            const { sender, recipient, activity, json } =
                await getSentActivity();

            expect(activity).toBeInstanceOf(Accept);
            expect(sender).toEqual({ identifier: 'index' });
            expect(recipient.id?.href).toEqual(aliceApId);
            expect(json.actor).toEqual(ourApId);
            expect(json.object).toEqual(followReference);
        });

        it('stores the Accept', async () => {
            await handler.handle(mockContext, await createFollow());

            const { activity } = await getSentActivity();
            const storedAccept = getStoredActivity('Accept');

            expect(storedAccept?.id).toEqual(activity.id?.href);
            expect(storedAccept?.actor).toEqual(ourApId);
            expect(storedAccept?.object).toEqual(followReference);
        });

        it('stores the Follow and its sender', async () => {
            await handler.handle(mockContext, await createFollow());

            const storedKeys = vi
                .mocked(mockContext.data.globaldb.set)
                .mock.calls.map(([key]) => key);

            expect(storedKeys).toContainEqual([followApId]);
            expect(storedKeys).toContainEqual([aliceApId]);
        });
    });

    describe('when the follow is not allowed', () => {
        beforeEach(() => {
            vi.mocked(
                mockModerationService.canInteractWithAccount,
            ).mockResolvedValue(false);
        });

        it('does not record the follow', async () => {
            await handler.handle(mockContext, await createFollow());

            expect(mockAccountService.followAccount).not.toHaveBeenCalled();
        });

        it('sends a Reject of the Follow to the follower', async () => {
            await handler.handle(mockContext, await createFollow());

            const { sender, recipient, activity, json } =
                await getSentActivity();

            expect(activity).toBeInstanceOf(Reject);
            expect(sender).toEqual({ identifier: 'index' });
            expect(recipient.id?.href).toEqual(aliceApId);
            expect(json.actor).toEqual(ourApId);
            expect(json.object).toEqual(followReference);
        });

        it('stores the Reject', async () => {
            await handler.handle(mockContext, await createFollow());

            const { activity } = await getSentActivity();
            const storedReject = getStoredActivity('Reject');

            expect(storedReject?.id).toEqual(activity.id?.href);
            expect(storedReject?.actor).toEqual(ourApId);
            expect(storedReject?.object).toEqual(followReference);
        });
    });

    describe('when the Follow cannot be handled', () => {
        it('ignores a Follow without an id', async () => {
            await handler.handle(
                mockContext,
                await createFollow({ id: false }),
            );

            expect(mockAccountService.followAccount).not.toHaveBeenCalled();
            expect(sendActivity).not.toHaveBeenCalled();
        });

        it('ignores a Follow whose object is not one of our actors', async () => {
            vi.mocked(mockContext.parseUri).mockReturnValue(null);

            await handler.handle(mockContext, await createFollow());

            expect(mockAccountService.followAccount).not.toHaveBeenCalled();
            expect(sendActivity).not.toHaveBeenCalled();
        });

        it('ignores a Follow whose actor URL resolves to a different actor', async () => {
            const follow = new Follow({
                id: new URL('https://attacker.example/follows/1'),
                actor: new URL('https://attacker.example/actor'),
                object: new URL(ourApId),
            });
            Object.assign(mockContext, {
                documentLoader: redirectingDocumentLoader({
                    id: aliceApId,
                    type: 'Person',
                }),
            });

            await handler.handle(mockContext, follow);

            expect(mockAccountService.ensureByApId).not.toHaveBeenCalled();
            expect(mockAccountService.followAccount).not.toHaveBeenCalled();
            expect(sendActivity).not.toHaveBeenCalled();
        });

        it('ignores a Follow when the follower id resolves to a different account', async () => {
            const otherAccount = {
                id: 3,
                apId: new URL('https://other.example/users/bob'),
            } as unknown as Account;
            // Simulates ensureByApId fetching the sender and finding another
            // actor's document: only a non-exact lookup follows it
            vi.mocked(mockAccountService.ensureByApId).mockImplementation(
                async (apId: URL, options?: { exact?: boolean }) => {
                    if (apId.href === ourApId) {
                        return ok(ourAccount);
                    }
                    return options?.exact
                        ? (error('invalid-data') as never)
                        : ok(otherAccount);
                },
            );

            await handler.handle(mockContext, await createFollow());

            expect(mockAccountService.followAccount).not.toHaveBeenCalled();
            expect(sendActivity).not.toHaveBeenCalled();
        });

        it('ignores a Follow when the followed account cannot be resolved', async () => {
            vi.mocked(mockAccountService.ensureByApId).mockImplementation(
                async (apId: URL) =>
                    apId.href === ourApId
                        ? (error('not-found') as never)
                        : ok(aliceAccount),
            );

            await handler.handle(mockContext, await createFollow());

            expect(mockAccountService.followAccount).not.toHaveBeenCalled();
            expect(sendActivity).not.toHaveBeenCalled();
        });
    });
});
