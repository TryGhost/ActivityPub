import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import dnsCallback from 'node:dns';
import { Resolver } from 'node:dns/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import { isValidPublicIPv4Address, UrlError } from '@fedify/vocab-runtime';

import {
    fetchPublic,
    MAX_REDIRECTS,
    MAX_RESPONSE_SIZE,
    ResponseTooLargeError,
    TIMEOUT_MS,
} from '@/helpers/public-fetch';

vi.mock('@fedify/vocab-runtime', async (importOriginal) => {
    const original =
        await importOriginal<typeof import('@fedify/vocab-runtime')>();

    return {
        ...original,
        isValidPublicIPv4Address: vi.fn(original.isValidPublicIPv4Address),
    };
});

// IP literals so the address check needs no DNS lookup
const PUBLIC_URL = 'https://1.1.1.1/ghost/.well-known/jwks.json';
const OTHER_PUBLIC_URL = 'https://8.8.8.8/jwks.json';
const NON_PUBLIC_URL = 'http://10.0.0.2/';

function dnsError(code: string) {
    return Object.assign(new Error(code), { code });
}

function resolveTo(
    v4: () => Promise<string[]>,
    v6: () => Promise<string[]> = () => Promise.reject(dnsError('ENODATA')),
) {
    vi.spyOn(Resolver.prototype, 'resolve4').mockImplementation(v4);
    vi.spyOn(Resolver.prototype, 'resolve6').mockImplementation(v6);
}

function redirect(location: string, status = 302) {
    return new Response(null, { status, headers: { location } });
}

describe('fetchPublic', () => {
    beforeEach(() => {
        vi.stubEnv('NODE_ENV', 'production');
        vi.stubEnv('ALLOW_PRIVATE_ADDRESS', 'false');
        vi.stubGlobal('fetch', vi.fn());
    });

    afterEach(() => {
        vi.unstubAllEnvs();
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
    });

    function fetchedUrls() {
        return vi.mocked(fetch).mock.calls.map(([url]) => String(url));
    }

    it('returns the response from a public address', async () => {
        vi.mocked(fetch).mockResolvedValue(Response.json({ ok: true }));

        const response = await fetchPublic(PUBLIC_URL);

        expect(await response.json()).toEqual({ ok: true });
        expect(fetchedUrls()).toEqual([PUBLIC_URL]);
    });

    it('follows redirects between public addresses', async () => {
        vi.mocked(fetch)
            .mockResolvedValueOnce(redirect(OTHER_PUBLIC_URL, 301))
            .mockResolvedValueOnce(Response.json({ ok: true }));

        const response = await fetchPublic(PUBLIC_URL);

        expect(await response.json()).toEqual({ ok: true });
        expect(fetchedUrls()).toEqual([PUBLIC_URL, OTHER_PUBLIC_URL]);
    });

    it('resolves relative redirects against the current URL', async () => {
        vi.mocked(fetch)
            .mockResolvedValueOnce(redirect('/moved'))
            .mockResolvedValueOnce(Response.json({ ok: true }));

        await fetchPublic(PUBLIC_URL);

        expect(fetchedUrls()).toEqual([PUBLIC_URL, 'https://1.1.1.1/moved']);
    });

    it('does not request a non-public address', async () => {
        await expect(fetchPublic(NON_PUBLIC_URL)).rejects.toThrow(UrlError);
        expect(fetch).not.toHaveBeenCalled();
    });

    it.each([
        NON_PUBLIC_URL,
        'http://127.0.0.1:8080/',
        'http://10.0.0.1/',
        'http://localhost/',
    ])('does not follow a redirect to %s', async (location) => {
        vi.mocked(fetch).mockResolvedValueOnce(redirect(location));

        await expect(fetchPublic(PUBLIC_URL)).rejects.toThrow(UrlError);
        expect(fetchedUrls()).toEqual([PUBLIC_URL]);
    });

    it('gives up after too many redirects', async () => {
        vi.mocked(fetch).mockImplementation(async () => redirect(PUBLIC_URL));

        await expect(fetchPublic(PUBLIC_URL)).rejects.toThrow(
            'Too many redirects',
        );
        expect(fetch).toHaveBeenCalledTimes(MAX_REDIRECTS + 1);
    });

    it('returns a redirect without a location as the response', async () => {
        vi.mocked(fetch).mockResolvedValue(new Response(null, { status: 304 }));

        const response = await fetchPublic(PUBLIC_URL);

        expect(response.status).toBe(304);
    });

    it('keeps the headers and signal of a Request on every hop', async () => {
        const controller = new AbortController();
        vi.mocked(fetch)
            .mockResolvedValueOnce(redirect(OTHER_PUBLIC_URL))
            .mockResolvedValueOnce(Response.json({}));

        await fetchPublic(
            new Request(PUBLIC_URL, {
                headers: { accept: 'application/json' },
                signal: controller.signal,
            }),
        );

        controller.abort();

        const inits = vi.mocked(fetch).mock.calls.map(([, init]) => init);
        expect(inits).toHaveLength(2);
        for (const init of inits) {
            expect(new Headers(init?.headers).get('accept')).toBe(
                'application/json',
            );
            expect(init?.signal?.aborted).toBe(true);
        }
    });

    describe('with httpsOnly', () => {
        it('does not request a plain HTTP URL', async () => {
            await expect(
                fetchPublic('http://1.1.1.1/', undefined, { httpsOnly: true }),
            ).rejects.toThrow(UrlError);
            expect(fetch).not.toHaveBeenCalled();
        });

        it('does not follow a redirect to plain HTTP', async () => {
            vi.mocked(fetch).mockResolvedValueOnce(
                redirect('http://8.8.8.8/jwks.json'),
            );

            await expect(
                fetchPublic(PUBLIC_URL, undefined, { httpsOnly: true }),
            ).rejects.toThrow(UrlError);
            expect(fetchedUrls()).toEqual([PUBLIC_URL]);
        });
    });

    it('sets the given search params on every hop', async () => {
        vi.mocked(fetch)
            .mockResolvedValueOnce(redirect(OTHER_PUBLIC_URL))
            .mockResolvedValueOnce(Response.json({}));

        await fetchPublic(PUBLIC_URL, undefined, {
            searchParams: { check: '1' },
        });

        expect(fetchedUrls()).toEqual([
            `${PUBLIC_URL}?check=1`,
            `${OTHER_PUBLIC_URL}?check=1`,
        ]);
    });

    it('reads a body up to the size limit', async () => {
        vi.mocked(fetch).mockResolvedValue(
            new Response('x'.repeat(MAX_RESPONSE_SIZE)),
        );

        const response = await fetchPublic(PUBLIC_URL);

        expect((await response.text()).length).toBe(MAX_RESPONSE_SIZE);
    });

    it('refuses a body over the size limit', async () => {
        vi.mocked(fetch).mockResolvedValue(
            new Response('x'.repeat(MAX_RESPONSE_SIZE + 1)),
        );

        const response = await fetchPublic(PUBLIC_URL);

        await expect(response.text()).rejects.toThrow(ResponseTooLargeError);
    });

    it('stops reading a body once it is over the size limit', async () => {
        const chunk = new Uint8Array(64 * 1024);
        let chunksRead = 0;

        vi.mocked(fetch).mockResolvedValue(
            new Response(
                new ReadableStream({
                    pull(controller) {
                        chunksRead++;
                        if (chunksRead > 64) {
                            controller.close();
                        } else {
                            controller.enqueue(chunk);
                        }
                    },
                }),
            ),
        );

        const response = await fetchPublic(PUBLIC_URL);

        await expect(response.arrayBuffer()).rejects.toThrow(
            ResponseTooLargeError,
        );
        expect(chunksRead).toBeLessThan(
            MAX_RESPONSE_SIZE / chunk.byteLength + 5,
        );
    });

    it('aborts the fetch once the time limit is reached', async () => {
        const timeout = new AbortController();
        vi.spyOn(AbortSignal, 'timeout').mockReturnValue(timeout.signal);
        vi.mocked(fetch).mockResolvedValue(Response.json({}));

        await fetchPublic(PUBLIC_URL);

        const signal = vi.mocked(fetch).mock.calls[0][1]?.signal;
        expect(AbortSignal.timeout).toHaveBeenCalledWith(TIMEOUT_MS);
        expect(signal?.aborted).toBe(false);

        timeout.abort();

        expect(signal?.aborted).toBe(true);
    });

    it('stops waiting for the address lookup once the time limit is reached', async () => {
        vi.unstubAllGlobals();

        const timeout = new AbortController();
        vi.spyOn(AbortSignal, 'timeout').mockReturnValue(timeout.signal);
        resolveTo(
            () => new Promise(() => {}),
            () => new Promise(() => {}),
        );

        const result = fetchPublic('https://stalled.example/');
        timeout.abort(new DOMException('Timed out', 'TimeoutError'));

        await expect(result).rejects.toThrow('Timed out');
    });

    it.each([
        ['ENODATA', 'ENOTFOUND'],
        ['ENOTFOUND', 'ENOTFOUND'],
        ['ESERVFAIL', 'EAI_AGAIN'],
        ['ECONNREFUSED', 'EAI_AGAIN'],
    ])('reports a failed lookup (%s) as %s', async (resolverCode, code) => {
        vi.unstubAllGlobals();
        resolveTo(() => Promise.reject(dnsError(resolverCode)));

        await expect(
            fetchPublic(`https://${resolverCode.toLowerCase()}.example/`),
        ).rejects.toMatchObject({ cause: { code } });
    });

    describe('when connecting', () => {
        let server: Server;
        let url: string;
        let requests: number;

        beforeEach(async () => {
            vi.unstubAllGlobals();

            requests = 0;
            server = createServer((_req, res) => {
                requests++;
                res.end('ok');
            });

            await new Promise<void>((resolve) =>
                server.listen(0, '127.0.0.1', resolve),
            );

            const { port } = server.address() as AddressInfo;
            url = `http://site.example:${port}/`;

            vi.spyOn(dnsCallback, 'lookup');
            resolveTo(() => Promise.resolve(['127.0.0.1']));
        });

        afterEach(async () => {
            server.closeAllConnections();
            await new Promise((resolve) => server.close(resolve));
        });

        it('refuses a non-public address', async () => {
            await expect(fetchPublic(url)).rejects.toMatchObject({
                cause: expect.any(UrlError),
            });
            expect(requests).toBe(0);
        });

        it('requests an address that passes the check', async () => {
            vi.mocked(isValidPublicIPv4Address).mockReturnValueOnce(true);

            const response = await fetchPublic(url);

            expect(await response.text()).toBe('ok');
            expect(requests).toBe(1);
            expect(dnsCallback.lookup).not.toHaveBeenCalled();
        });
    });

    it('refuses methods other than GET', async () => {
        await expect(
            fetchPublic(PUBLIC_URL, { method: 'POST', body: 'x' }),
        ).rejects.toThrow('Only GET');
        expect(fetch).not.toHaveBeenCalled();
    });

    it('allows non-public addresses in local environments when configured to', async () => {
        vi.stubEnv('NODE_ENV', 'testing');
        vi.stubEnv('ALLOW_PRIVATE_ADDRESS', 'true');
        vi.mocked(fetch)
            .mockResolvedValueOnce(redirect(NON_PUBLIC_URL))
            .mockResolvedValueOnce(Response.json({}));

        await fetchPublic(PUBLIC_URL);

        expect(fetchedUrls()).toEqual([PUBLIC_URL, NON_PUBLIC_URL]);
    });
});
