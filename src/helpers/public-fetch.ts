import { UrlError } from '@fedify/vocab-runtime';
import {
    openDirectFetch,
    openPublicFetch,
} from '@fedify/vocab-runtime/internal';

import { allowPrivateAddress } from '@/helpers/environment';

export const MAX_REDIRECTS = 5;

const NULL_BODY_STATUSES = new Set([204, 205, 304]);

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
 * Each hop connects to the addresses that were checked, rather than
 * resolving the hostname a second time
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
        url = prepareHop(url, options);

        const session = await openSession(url, request.signal);

        try {
            const response = await session.fetch(url, {
                headers: request.headers,
                signal: request.signal,
            });

            const location = response.headers.get('location');

            if (response.status < 300 || response.status >= 400 || !location) {
                return await detach(response);
            }

            url = new URL(location, url);
        } finally {
            await session.close();
        }
    }

    throw new Error(`Too many redirects fetching ${request.url}`);
}

function prepareHop(
    url: URL,
    { httpsOnly = false, searchParams = {} }: PublicFetchOptions,
): URL {
    if (httpsOnly && url.protocol !== 'https:') {
        throw new UrlError(`Only HTTPS is allowed: ${url.href}`);
    }

    const prepared = new URL(url);

    for (const [name, value] of Object.entries(searchParams)) {
        prepared.searchParams.set(name, value);
    }

    return prepared;
}

/**
 * Open a fetch session for a URL, giving up as soon as the signal aborts, as
 * the address check can't be cancelled once it has started
 */
async function openSession(url: URL, signal: AbortSignal) {
    signal.throwIfAborted();

    const opening = allowPrivateAddress()
        ? openDirectFetch(url)
        : openPublicFetch(url, { signal });

    let onAbort = () => {};

    const aborted = new Promise<never>((_resolve, reject) => {
        onAbort = () => reject(signal.reason);
        signal.addEventListener('abort', onAbort, { once: true });
    });

    try {
        return await Promise.race([opening, aborted]);
    } catch (err) {
        opening.then(
            (session) => session.close(),
            () => {},
        );

        throw err;
    } finally {
        signal.removeEventListener('abort', onAbort);
    }
}

/**
 * Copy a response so it can be read after its session is closed
 */
async function detach(response: Response): Promise<Response> {
    return new Response(
        NULL_BODY_STATUSES.has(response.status)
            ? null
            : await response.arrayBuffer(),
        {
            status: response.status,
            statusText: response.statusText,
            headers: response.headers,
        },
    );
}
