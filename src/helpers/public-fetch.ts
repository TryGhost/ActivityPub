import dns from 'node:dns';
import type { LookupFunction } from 'node:net';

import {
    isValidPublicIPv4Address,
    isValidPublicIPv6Address,
    UrlError,
    validatePublicUrl,
} from '@fedify/vocab-runtime';
import { Agent } from 'undici';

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
        url = await prepareHop(url, options, request.signal);

        const response = await requestHop(url, request);
        const location = response.headers.get('location');

        if (response.status < 300 || response.status >= 400 || !location) {
            return response;
        }

        response.body?.cancel().catch(() => {});

        url = new URL(location, url);
    }

    throw new Error(`Too many redirects fetching ${request.url}`);
}

async function prepareHop(
    url: URL,
    { httpsOnly = false, searchParams = {} }: PublicFetchOptions,
    signal: AbortSignal,
): Promise<URL> {
    signal.throwIfAborted();

    if (httpsOnly && url.protocol !== 'https:') {
        throw new UrlError(`Only HTTPS is allowed: ${url.href}`);
    }

    if (!allowPrivateAddress()) {
        await abortable(validatePublicUrl(url.href), signal);
    }

    const prepared = new URL(url);

    for (const [name, value] of Object.entries(searchParams)) {
        prepared.searchParams.set(name, value);
    }

    return prepared;
}

/**
 * Wait for a promise only until the signal aborts, for work that can't be
 * cancelled once it has started
 */
async function abortable<T>(promise: Promise<T>, signal: AbortSignal) {
    let onAbort = () => {};

    const aborted = new Promise<never>((_resolve, reject) => {
        onAbort = () => reject(signal.reason);
        signal.addEventListener('abort', onAbort, { once: true });
    });

    try {
        return await Promise.race([promise, aborted]);
    } finally {
        signal.removeEventListener('abort', onAbort);
    }
}

async function requestHop(url: URL, request: Request): Promise<Response> {
    const init: RequestInit = {
        headers: request.headers,
        signal: request.signal,
        redirect: 'manual',
    };

    if (allowPrivateAddress()) {
        return fetch(url, init);
    }

    try {
        return await fetch(url, {
            ...init,
            dispatcher: getPublicAgent(),
        } as RequestInit);
    } catch (err) {
        throw findUrlError(err) ?? err;
    }
}

let publicAgent: Agent | undefined;

/**
 * An agent whose connections resolve the hostname through
 * `lookupPublicAddress`, so the address a request connects to is the address
 * that was checked
 */
function getPublicAgent(): Agent {
    publicAgent ??= new Agent({ connect: { lookup: lookupPublicAddress } });

    return publicAgent;
}

const lookupPublicAddress: LookupFunction = (hostname, options, callback) => {
    dns.lookup(hostname, { ...options, all: true }, (err, addresses) => {
        if (err) {
            callback(err, []);
            return;
        }

        const refused = addresses.find(
            ({ address, family }) =>
                !(family === 6
                    ? isValidPublicIPv6Address(address)
                    : isValidPublicIPv4Address(address)),
        );

        if (refused || addresses.length === 0) {
            callback(
                new UrlError(
                    `Invalid or private address: ${refused?.address ?? hostname}`,
                ),
                [],
            );
            return;
        }

        if (options.all) {
            callback(null, addresses);
        } else {
            callback(null, addresses[0].address, addresses[0].family);
        }
    });
};

/**
 * `fetch()` wraps an error raised while connecting, so look for ours in the
 * chain of causes
 */
function findUrlError(err: unknown): UrlError | null {
    for (let depth = 0; depth < 5 && err instanceof Error; depth++) {
        if (err instanceof UrlError) {
            return err;
        }

        err = err.cause;
    }

    return null;
}
