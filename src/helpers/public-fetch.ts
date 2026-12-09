import { UrlError, validatePublicUrl } from '@fedify/vocab-runtime';

import { allowPrivateAddress } from '@/helpers/environment';

export const MAX_REDIRECTS = 5;

/** Counted after the body is decompressed */
export const MAX_RESPONSE_SIZE = 1024 * 1024;

/** Covers every redirect and reading the body */
export const TIMEOUT_MS = 10_000;

export class ResponseTooLargeError extends Error {
    constructor(url: URL) {
        super(`Response from ${url.href} exceeds ${MAX_RESPONSE_SIZE} bytes`);

        this.name = 'ResponseTooLargeError';
    }
}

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

    const signal = AbortSignal.any([
        request.signal,
        AbortSignal.timeout(TIMEOUT_MS),
    ]);

    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
        url = await prepareHop(url, options);

        const response = await fetch(url, {
            headers: request.headers,
            signal,
            redirect: 'manual',
        });

        const location = response.headers.get('location');

        if (response.status < 300 || response.status >= 400 || !location) {
            return limitBodySize(response, url);
        }

        url = new URL(location, url);
    }

    throw new Error(`Too many redirects fetching ${request.url}`);
}

function limitBodySize(response: Response, url: URL): Response {
    if (!response.body) {
        return response;
    }

    let size = 0;

    const body = response.body.pipeThrough(
        new TransformStream<Uint8Array, Uint8Array>({
            transform(chunk, controller) {
                size += chunk.byteLength;

                if (size > MAX_RESPONSE_SIZE) {
                    controller.error(new ResponseTooLargeError(url));

                    return;
                }

                controller.enqueue(chunk);
            },
        }),
    );

    return new Response(body, {
        status: response.status,
        statusText: response.statusText,
        headers: response.headers,
    });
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
