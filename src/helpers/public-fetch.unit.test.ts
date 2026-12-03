import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { isIP } from 'node:net';

import { UrlError } from '@fedify/vocab-runtime';
import * as fedifyInternal from '@fedify/vocab-runtime/internal';

import {
    MAX_PUBLIC_FETCH_REDIRECTS,
    publicFetch,
} from '@/helpers/public-fetch';

vi.mock('@fedify/vocab-runtime/internal', async () => {
    const original = await vi.importActual<
        typeof import('@fedify/vocab-runtime/internal')
    >('@fedify/vocab-runtime/internal');

    return {
        ...original,
        openPublicFetch: vi.fn(),
        openDirectFetch: vi.fn(),
    };
});

function redirectTo(location: string, status = 302) {
    return new Response(null, { status, headers: { location } });
}

describe('publicFetch', () => {
    let send: ReturnType<typeof vi.fn<typeof fetch>>;
    let close: ReturnType<typeof vi.fn<() => Promise<void>>>;

    beforeEach(async () => {
        const original = await vi.importActual<
            typeof import('@fedify/vocab-runtime/internal')
        >('@fedify/vocab-runtime/internal');

        send = vi.fn<typeof fetch>();
        close = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);

        const openSession = async (url: URL | string) => ({
            url: new URL(url),
            fetch: send,
            close,
        });

        // Hostnames get a fake session so nothing is resolved or requested,
        // while IP addresses and localhost go through Fedify's own check
        vi.mocked(fedifyInternal.openPublicFetch).mockImplementation(
            async (url, options) => {
                const hostname = new URL(url).hostname.replace(/^\[|\]$/g, '');

                if (isIP(hostname) !== 0 || hostname === 'localhost') {
                    return original.openPublicFetch(url, options);
                }

                return openSession(url);
            },
        );
        vi.mocked(fedifyInternal.openDirectFetch).mockImplementation(
            openSession,
        );

        vi.stubEnv('NODE_ENV', 'production');
        vi.stubEnv('ALLOW_PRIVATE_ADDRESS', '');
    });

    afterEach(() => {
        vi.unstubAllEnvs();
        vi.clearAllMocks();
    });

    it('returns the response of a public HTTPS URL', async () => {
        send.mockResolvedValue(
            Response.json({ keys: [] }, { status: 200, statusText: 'OK' }),
        );

        const response = await publicFetch(
            'https://example.com/ghost/.well-known/jwks.json',
            { headers: { 'cache-control': 'no-cache' } },
        );

        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({ keys: [] });

        const [url, init] = send.mock.calls[0];

        expect(String(url)).toBe(
            'https://example.com/ghost/.well-known/jwks.json',
        );
        expect(new Headers(init?.headers).get('cache-control')).toBe(
            'no-cache',
        );
        expect(close).toHaveBeenCalledTimes(1);
    });

    it('returns error responses rather than throwing', async () => {
        send.mockResolvedValue(new Response('Not Found', { status: 404 }));

        const response = await publicFetch('https://example.com/');

        expect(response.status).toBe(404);
        expect(await response.text()).toBe('Not Found');
    });

    it('returns responses that cannot have a body', async () => {
        send.mockResolvedValue(new Response(null, { status: 204 }));

        const response = await publicFetch('https://example.com/');

        expect(response.status).toBe(204);
    });

    it('follows redirects', async () => {
        send.mockResolvedValueOnce(
            redirectTo('https://other.example/next'),
        ).mockResolvedValueOnce(new Response('done'));

        const response = await publicFetch('https://example.com/start');

        expect(await response.text()).toBe('done');
        expect(
            vi
                .mocked(fedifyInternal.openPublicFetch)
                .mock.calls.map(([url]) => String(url)),
        ).toEqual(['https://example.com/start', 'https://other.example/next']);
        expect(close).toHaveBeenCalledTimes(2);
    });

    it('resolves relative redirects against the current URL', async () => {
        send.mockResolvedValueOnce(redirectTo('/next')).mockResolvedValueOnce(
            new Response('done'),
        );

        await publicFetch('https://example.com/start');

        expect(String(send.mock.calls[1][0])).toBe('https://example.com/next');
    });

    it.each([
        'https://169.254.0.1/',
        'https://127.0.0.1/',
        'https://10.0.0.1/',
        'https://[::1]/',
        'https://localhost/',
    ])('rejects a redirect to %s', async (location) => {
        vi.mocked(fedifyInternal.openPublicFetch).mockImplementationOnce(
            async (url) => ({ url: new URL(url), fetch: send, close }),
        );
        send.mockResolvedValueOnce(redirectTo(location));

        await expect(
            publicFetch('https://example.com/start'),
        ).rejects.toBeInstanceOf(UrlError);

        expect(send).toHaveBeenCalledTimes(1);
    });

    it('rejects a redirect to an http URL', async () => {
        send.mockResolvedValueOnce(redirectTo('http://other.example/'));

        await expect(
            publicFetch('https://example.com/start'),
        ).rejects.toBeInstanceOf(UrlError);

        expect(send).toHaveBeenCalledTimes(1);
    });

    it('rejects an http URL', async () => {
        await expect(publicFetch('http://example.com/')).rejects.toBeInstanceOf(
            UrlError,
        );

        expect(send).not.toHaveBeenCalled();
    });

    it('rejects a URL that is not public', async () => {
        await expect(publicFetch('https://10.0.0.1/')).rejects.toBeInstanceOf(
            UrlError,
        );

        expect(send).not.toHaveBeenCalled();
    });

    it('gives up after too many redirects', async () => {
        send.mockImplementation(async () =>
            redirectTo('https://example.com/loop'),
        );

        await expect(
            publicFetch('https://example.com/loop'),
        ).rejects.toBeInstanceOf(UrlError);

        expect(send).toHaveBeenCalledTimes(MAX_PUBLIC_FETCH_REDIRECTS + 1);
        expect(close).toHaveBeenCalledTimes(MAX_PUBLIC_FETCH_REDIRECTS + 1);
    });

    it('drops credential headers when redirected to another origin', async () => {
        send.mockResolvedValueOnce(
            redirectTo('https://other.example/next'),
        ).mockResolvedValueOnce(new Response('done'));

        await publicFetch('https://example.com/start', {
            headers: { authorization: 'Bearer token', accept: 'text/plain' },
        });

        const first = new Headers(send.mock.calls[0][1]?.headers);
        const second = new Headers(send.mock.calls[1][1]?.headers);

        expect(first.get('authorization')).toBe('Bearer token');
        expect(second.get('authorization')).toBeNull();
        expect(second.get('accept')).toBe('text/plain');
    });

    it('closes the session when the request fails', async () => {
        send.mockRejectedValue(new Error('network error'));

        await expect(publicFetch('https://example.com/')).rejects.toThrow(
            'network error',
        );

        expect(close).toHaveBeenCalledTimes(1);
    });

    it('only supports requests without a body', async () => {
        await expect(
            publicFetch('https://example.com/', { method: 'POST' }),
        ).rejects.toBeInstanceOf(TypeError);

        expect(send).not.toHaveBeenCalled();
    });

    it('allows http and private addresses in local environments that ask for it', async () => {
        vi.stubEnv('NODE_ENV', 'testing');
        vi.stubEnv('ALLOW_PRIVATE_ADDRESS', 'true');
        send.mockResolvedValueOnce(
            redirectTo('http://127.0.0.1/next'),
        ).mockResolvedValueOnce(new Response('done'));

        const response = await publicFetch('http://ghost.test/start');

        expect(await response.text()).toBe('done');
        expect(fedifyInternal.openPublicFetch).not.toHaveBeenCalled();
        expect(fedifyInternal.openDirectFetch).toHaveBeenCalledTimes(2);
    });

    it('ignores ALLOW_PRIVATE_ADDRESS outside local environments', async () => {
        vi.stubEnv('ALLOW_PRIVATE_ADDRESS', 'true');

        await expect(publicFetch('https://127.0.0.1/')).rejects.toBeInstanceOf(
            UrlError,
        );

        expect(fedifyInternal.openDirectFetch).not.toHaveBeenCalled();
    });
});
