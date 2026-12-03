import { type Actor, Article, isActor, Note, type Update } from '@fedify/vocab';

import type { AccountService } from '@/account/account.service';
import { mapActorToExternalAccountData } from '@/account/utils';
import type { FedifyContext } from '@/app';
import { exhaustiveCheck, getError, isError } from '@/core/result';
import type { PostService } from '@/post/post.service';

export class UpdateHandler {
    constructor(
        private readonly accountService: AccountService,
        private readonly postService: PostService,
    ) {}

    async handle(ctx: FedifyContext, update: Update) {
        ctx.data.logger.debug('Handling Update');

        if (!update.id) {
            ctx.data.logger.debug('Update missing id - exit');
            return;
        }

        if (!update.actorId) {
            ctx.data.logger.debug('Update missing actorId - exit');
            return;
        }

        const object = await update.getObject();

        if (object instanceof Note || object instanceof Article) {
            if (update.actorId.href !== object.attributionId?.href) {
                ctx.data.logger.debug(
                    'Update actor does not own the post - exit',
                    {
                        actorId: update.actorId.href,
                        objectId: object.id?.href,
                    },
                );
                return;
            }

            await this.postService.attachApprovedQuote(object);
            return;
        }

        if (!isActor(object)) {
            ctx.data.logger.debug('Update object is not an actor - exit');
            return;
        }

        const updatedActor = object as Actor;

        if (!updatedActor.id) {
            ctx.data.logger.debug('Update actor missing id - exit');
            return;
        }

        if (update.actorId.href !== updatedActor.id.href) {
            ctx.data.logger.debug(
                'Update actor does not own the object - exit',
                {
                    actorId: update.actorId.href,
                    objectId: updatedActor.id.href,
                },
            );
            return;
        }

        const accountData = await mapActorToExternalAccountData(updatedActor);

        const updateResult = await this.accountService.updateAccountByApId(
            updatedActor.id,
            {
                name: accountData.name,
                bio: accountData.bio,
                username: accountData.username,
                avatarUrl: accountData.avatar_url,
                bannerImageUrl: accountData.banner_image_url,
                url: accountData.url,
                customFields: accountData.custom_fields,
            },
        );

        if (isError(updateResult)) {
            const error = getError(updateResult);
            switch (error) {
                case 'account-not-found':
                    ctx.data.logger.debug(
                        'Update failed - account not found for apId',
                        {
                            apId: updatedActor.id,
                        },
                    );
                    return;
                case 'account-is-internal':
                    ctx.data.logger.debug(
                        'Update ignored - internal accounts cannot be updated via federation',
                        {
                            apId: updatedActor.id,
                        },
                    );
                    return;
                default:
                    return exhaustiveCheck(error);
            }
        }
    }
}
