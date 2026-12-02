import { QuoteRequest } from '@fedify/vocab';

import type { FedifyRequestContext } from '@/app';

export class QuoteRequestDispatcher {
    async dispatch(ctx: FedifyRequestContext, data: Record<'id', string>) {
        const id = ctx.getObjectUri(QuoteRequest, data);
        const exists = await ctx.data.globaldb.get([id.href]);
        if (!exists) {
            return null;
        }
        return QuoteRequest.fromJsonLd(exists);
    }
}
