import { Resolver } from 'node:dns/promises';
import { isIP, type LookupFunction } from 'node:net';

import {
    isValidPublicIPv4Address,
    isValidPublicIPv6Address,
    UrlError,
} from '@fedify/vocab-runtime';
import { Agent } from 'undici';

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
        url = prepareHop(url, options);

        const response = await fetch(url, {
            headers: request.headers,
            signal,
            redirect: 'manual',
            dispatcher: allowPrivateAddress() ? undefined : publicAgent,
            // Node's `fetch()` takes a dispatcher, but its types leave it out
        } as RequestInit);

        const location = response.headers.get('location');

        if (response.status < 300 || response.status >= 400 || !location) {
            return limitBodySize(response, url);
        }

        url = new URL(location, url);
    }

    throw new Error(`Too many redirects fetching ${request.url}`);
}

/**
 * Uses c-ares, as `dns.lookup()` holds one of libuv's four threads until the
 * system resolver gives up
 */
const resolver = new Resolver();

function isPublicAddress(address: string): boolean {
    return isIP(address) === 6
        ? isValidPublicIPv6Address(address)
        : isValidPublicIPv4Address(address);
}

async function resolvePublicAddresses(hostname: string) {
    const [v4, v6] = await Promise.allSettled([
        resolver.resolve4(hostname),
        resolver.resolve6(hostname),
    ]);

    const addresses = [
        ...(v4.status === 'fulfilled' ? v4.value : []).map((address) => ({
            address,
            family: 4,
        })),
        ...(v6.status === 'fulfilled' ? v6.value : []).map((address) => ({
            address,
            family: 6,
        })),
    ];

    if (addresses.length === 0) {
        const notFound = [v4, v6].every(
            (result) =>
                result.status === 'rejected' &&
                ['ENOTFOUND', 'ENODATA'].includes(result.reason?.code),
        );

        // The codes `dns.lookup()` gives, which the site ownership check
        // tells apart
        throw Object.assign(new Error(`DNS lookup failed: ${hostname}`), {
            code: notFound ? 'ENOTFOUND' : 'EAI_AGAIN',
        });
    }

    if (!addresses.every(({ address }) => isPublicAddress(address))) {
        throw new UrlError(`Invalid or private address: ${hostname}`);
    }

    return addresses;
}

/** A lookup for connections that may only use public addresses */
const lookupPublicAddress: LookupFunction = (hostname, options, callback) => {
    resolvePublicAddresses(hostname).then(
        (addresses) => {
            const matching = addresses.filter(
                ({ family }) => !options.family || family === options.family,
            );

            if (matching.length === 0) {
                callback(
                    Object.assign(new Error(`No address for ${hostname}`), {
                        code: 'ENOTFOUND',
                    }),
                    [],
                );
            } else if (options.all) {
                callback(null, matching);
            } else {
                callback(null, matching[0].address, matching[0].family);
            }
        },
        (err) => callback(err, []),
    );
};

const publicAgent = new Agent({ connect: { lookup: lookupPublicAddress } });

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

function prepareHop(
    url: URL,
    { httpsOnly = false, searchParams = {} }: PublicFetchOptions,
): URL {
    if (httpsOnly && url.protocol !== 'https:') {
        throw new UrlError(`Only HTTPS is allowed: ${url.href}`);
    }

    if (!allowPrivateAddress()) {
        checkHost(url);
    }

    const prepared = new URL(url);

    for (const [name, value] of Object.entries(searchParams)) {
        prepared.searchParams.set(name, value);
    }

    return prepared;
}

/**
 * Hostnames are checked as they are looked up to connect, but connecting to an
 * IP address skips the lookup
 */
function checkHost(url: URL) {
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
        throw new UrlError(`Unsupported protocol: ${url.protocol}`);
    }

    const host = url.hostname.replace(/^\[(.*)\]$/, '$1');

    if (host === 'localhost' || (isIP(host) !== 0 && !isPublicAddress(host))) {
        throw new UrlError(`Invalid or private address: ${url.href}`);
    }
}
