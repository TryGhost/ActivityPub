import type { Federation } from '@fedify/fedify';

import type { ContextData } from '@/app';

// Options for Fedify getters such as getAttachments() and getTags() that read
// only values embedded in the object and skip the rest instead of fetching them
export const embeddedOnlyGetterOptions = {
    documentLoader: async (url: string): Promise<never> => {
        throw new Error(`Not fetching ${url}`);
    },
    suppressError: true,
};

export function createFedifyCtxForHost(
    fedify: Federation<ContextData>,
    host: string,
    ctxData: ContextData,
) {
    let hostUrl: URL;

    try {
        hostUrl = new URL(`https://${host}`);
    } catch (_error) {
        throw new Error(`Invalid host URL: https://${host}`);
    }

    return fedify.createContext(hostUrl, {
        globaldb: ctxData.globaldb,
        logger: ctxData.logger,
    });
}
