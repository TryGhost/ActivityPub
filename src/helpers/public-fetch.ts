import { UrlError } from '@fedify/vocab-runtime';
import {
    openDirectFetch,
    openPublicFetch,
} from '@fedify/vocab-runtime/internal';

import { isLocalEnvironment } from '@/helpers/environment';

export const MAX_PUBLIC_FETCH_REDIRECTS = 5;

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

const NULL_BODY_STATUSES = new Set([204, 205, 304]);

/**
 * Headers that must not follow a redirect to another origin
 */
const CREDENTIAL_HEADERS = ['authorization', 'cookie', 'proxy-authorization'];

function allowPrivateAddress() {
    return (
        process.env.ALLOW_PRIVATE_ADDRESS === 'true' &&
        isLocalEnvironment(process.env.NODE_ENV)
    );
}

/**
 * `fetch()` for URLs on hosts outside this service
 *
 * Only HTTPS URLs on public addresses are requested, redirects included.
 * Local environments that set `ALLOW_PRIVATE_ADDRESS` skip both rules, as
 * they talk to plain http services on private addresses.
 *
 * @throws {UrlError} If a URL in the chain is not allowed
 */
export async function publicFetch(
    input: Request | URL | string,
    init?: RequestInit,
): Promise<Response> {
    const request = new Request(input, init);

    if (request.method !== 'GET' && request.method !== 'HEAD') {
        throw new TypeError('publicFetch() only supports GET and HEAD');
    }

    const unrestricted = allowPrivateAddress();
    const headers = new Headers(request.headers);

    let url = new URL(request.url);

    for (let hop = 0; hop <= MAX_PUBLIC_FETCH_REDIRECTS; hop++) {
        if (!unrestricted && url.protocol !== 'https:') {
            throw new UrlError(`Unsupported protocol: ${url.protocol}`);
        }

        const session = unrestricted
            ? await openDirectFetch(url)
            : await openPublicFetch(url, { signal: request.signal });

        try {
            const response = await session.fetch(url, {
                method: request.method,
                headers: new Headers(headers),
                signal: request.signal,
            });

            const location = response.headers.get('location');

            if (REDIRECT_STATUSES.has(response.status) && location) {
                const next = new URL(location, url);

                if (next.origin !== url.origin) {
                    for (const name of CREDENTIAL_HEADERS) {
                        headers.delete(name);
                    }
                }

                url = next;
                continue;
            }

            // The body can't be read once the session is closed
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
        } finally {
            await session.close();
        }
    }

    throw new UrlError('Too many redirects');
}
