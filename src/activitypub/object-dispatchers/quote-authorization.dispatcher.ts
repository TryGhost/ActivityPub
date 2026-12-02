import { QuoteAuthorization } from '@fedify/vocab';

import type { FedifyRequestContext } from '@/app';

export class QuoteAuthorizationDispatcher {
    async dispatch(ctx: FedifyRequestContext, data: Record<'id', string>) {
        const id = ctx.getObjectUri(QuoteAuthorization, data);
        const exists = await ctx.data.globaldb.get([id.href]);
        if (!exists) {
            return null;
        }
        return QuoteAuthorization.fromJsonLd(exists);
    }
}
