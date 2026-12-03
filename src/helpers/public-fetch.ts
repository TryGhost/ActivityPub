import { validatePublicUrl } from '@fedify/vocab-runtime';

import { allowPrivateAddress } from '@/helpers/environment';

export const MAX_REDIRECTS = 5;

/**
 * GET a URL on a site's public address, following redirects only to other
 * public addresses, the way Fedify's document loaders do
 *
 * Takes the same arguments as `fetch()` so it can be passed to ky as `fetch`
 */
export async function fetchPublic(
    input: string | URL | Request,
    init?: RequestInit,
): Promise<Response> {
    const request = new Request(input, init);

    if (request.method !== 'GET') {
        throw new Error(`Only GET is supported, got ${request.method}`);
    }

    let url = new URL(request.url);

    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
        if (!allowPrivateAddress()) {
            await validatePublicUrl(url.href);
        }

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
