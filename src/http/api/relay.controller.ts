import type { AppContext } from '@/app';
import { APIRoute, RequireRoles } from '@/http/decorators/route.decorator';
import { GhostRole } from '@/http/middleware/role-guard';
import type { RelaySharingService } from '@/integration/relay-sharing.service';

/**
 * Lets a site choose whether its public posts are sent to the relays
 * configured for the server (`RELAY_INBOXES`)
 */
export class RelayController {
    constructor(private readonly relaySharingService: RelaySharingService) {}

    @APIRoute('POST', 'actions/relay/enable', 'v2')
    @RequireRoles(GhostRole.Owner, GhostRole.Administrator)
    async handleEnable(ctx: AppContext) {
        await this.relaySharingService.enableForAccount(ctx.get('account'));

        return new Response(null, { status: 204 });
    }

    @APIRoute('POST', 'actions/relay/disable', 'v2')
    @RequireRoles(GhostRole.Owner, GhostRole.Administrator)
    async handleDisable(ctx: AppContext) {
        await this.relaySharingService.disableForAccount(ctx.get('account'));

        return new Response(null, { status: 204 });
    }
}
