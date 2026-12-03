import { UrlError, validatePublicUrl } from '@fedify/vocab-runtime';

import { allowPrivateAddress } from '@/helpers/environment';

export const MAX_REDIRECTS = 5;

export type PublicFetchOptions = {
    /** Refuse any hop that is not HTTPS */
    httpsOnly?: boolean;
    /**
     * Set on the URL of every hop, as a redirect does not have to keep the
     * query string
     */
    searchParams?: Record<string, string>;
};

/**
 * GET a URL on a site's public address, following redirects only to other
 * public addresses, the way Fedify's document loaders do
 *
 * Takes the same first two arguments as `fetch()` so it can be passed to ky as
 * `fetch`
 */
export async function fetchPublic(
    input: string | URL | Request,
    init?: RequestInit,
    options: PublicFetchOptions = {},
): Promise<Response> {
    const request = new Request(input, init);

    if (request.method !== 'GET') {
        throw new Error(`Only GET is supported, got ${request.method}`);
    }

    let url = new URL(request.url);

    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
        url = await prepareHop(url, options);

        const response = await fetch(url, {
            headers: request.headers,
            signal: request.signal,
            redirect: 'manual',
        });

        const location = response.headers.get('location');

        if (response.status < 300 || response.status >= 400 || !location) {
            return response;
        }

        url = new URL(location, url);
    }

    throw new Error(`Too many redirects fetching ${request.url}`);
}

async function prepareHop(
    url: URL,
    { httpsOnly = false, searchParams = {} }: PublicFetchOptions,
): Promise<URL> {
    if (httpsOnly && url.protocol !== 'https:') {
        throw new UrlError(`Only HTTPS is allowed: ${url.href}`);
    }

    if (!allowPrivateAddress()) {
        await validatePublicUrl(url.href);
    }

    const prepared = new URL(url);

    for (const [name, value] of Object.entries(searchParams)) {
        prepared.searchParams.set(name, value);
    }

    return prepared;
}
