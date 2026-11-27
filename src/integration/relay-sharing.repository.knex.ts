import type { Knex } from 'knex';

/**
 * Stores which accounts share their public posts with relays, and which posts
 * have been sent to the relays
 */
export class KnexRelaySharingRepository {
    constructor(private readonly db: Knex) {}

    async isEnabled(accountId: number): Promise<boolean> {
        const row = await this.db('relay_sharing_accounts')
            .where('account_id', accountId)
            .first('id');

        return row !== undefined;
    }

    async enable(accountId: number): Promise<void> {
        await this.db('relay_sharing_accounts')
            .insert({ account_id: accountId })
            .onConflict(['account_id'])
            .ignore();
    }

    async disable(accountId: number): Promise<void> {
        await this.db('relay_sharing_accounts')
            .where('account_id', accountId)
            .delete();
    }

    async isPostShared(postId: number): Promise<boolean> {
        const row = await this.db('relay_shared_posts')
            .where('post_id', postId)
            .first('id');

        return row !== undefined;
    }

    async addSharedPost(postId: number): Promise<void> {
        await this.db('relay_shared_posts')
            .insert({ post_id: postId })
            .onConflict(['post_id'])
            .ignore();
    }
}
