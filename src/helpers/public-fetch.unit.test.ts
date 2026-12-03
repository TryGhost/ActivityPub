import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import dns from 'node:dns';
import dnsPromises from 'node:dns/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import { UrlError, validatePublicUrl } from '@fedify/vocab-runtime';

import { fetchPublic, MAX_REDIRECTS } from '@/helpers/public-fetch';

vi.mock('@fedify/vocab-runtime', async (importOriginal) => {
    const original =
        await importOriginal<typeof import('@fedify/vocab-runtime')>();

    return {
        ...original,
        validatePublicUrl: vi.fn(original.validatePublicUrl),
    };
});

// IP literals so the address check needs no DNS lookup
const PUBLIC_URL = 'https://1.1.1.1/ghost/.well-known/jwks.json';
const OTHER_PUBLIC_URL = 'https://8.8.8.8/jwks.json';
const NON_PUBLIC_URL = 'http://10.0.0.2/';

function redirect(location: string, status = 302) {
    return new Response(null, { status, headers: { location } });
}

describe('fetchPublic', () => {
    beforeEach(() => {
        vi.stubEnv('NODE_ENV', 'production');
        vi.stubEnv('ALLOW_PRIVATE_ADDRESS', 'false');
        vi.stubGlobal('fetch', vi.fn());
        vi.mocked(validatePublicUrl).mockClear();
    });

    afterEach(() => {
        vi.unstubAllEnvs();
        vi.unstubAllGlobals();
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

    it('stops waiting for the address check when the request is aborted', async () => {
        vi.mocked(validatePublicUrl).mockImplementationOnce(
            () => new Promise(() => {}),
        );

        await expect(
            fetchPublic(PUBLIC_URL, { signal: AbortSignal.timeout(10) }),
        ).rejects.toThrow(expect.objectContaining({ name: 'TimeoutError' }));
        expect(fetch).not.toHaveBeenCalled();
    });

    it('does not start a request that is already aborted', async () => {
        await expect(
            fetchPublic(PUBLIC_URL, { signal: AbortSignal.abort() }),
        ).rejects.toThrow(expect.objectContaining({ name: 'AbortError' }));
        expect(validatePublicUrl).not.toHaveBeenCalled();
        expect(fetch).not.toHaveBeenCalled();
    });

    it('cancels the body of a redirect it follows', async () => {
        const redirectResponse = new Response('moved', {
            status: 302,
            headers: { location: OTHER_PUBLIC_URL },
        });
        vi.mocked(fetch)
            .mockResolvedValueOnce(redirectResponse)
            .mockResolvedValueOnce(Response.json({ ok: true }));

        await fetchPublic(PUBLIC_URL);

        await expect(redirectResponse.text()).rejects.toThrow();
    });

    describe('when connecting', () => {
        const HOSTNAME = 'site.test';

        let server: Server;
        let requests: number;

        beforeEach(async () => {
            vi.unstubAllGlobals();

            requests = 0;
            server = createServer((_req, res) => {
                requests++;
                res.end('internal');
            });

            await new Promise<void>((resolve) =>
                server.listen(0, '127.0.0.1', resolve),
            );
        });

        afterEach(async () => {
            vi.restoreAllMocks();

            await new Promise((resolve) => server.close(resolve));
        });

        it('does not connect to a non-public address that passed the earlier check', async () => {
            const { port } = server.address() as AddressInfo;

            // The hostname has a public address when it is checked...
            vi.spyOn(dnsPromises, 'lookup').mockResolvedValue([
                { address: '1.1.1.1', family: 4 },
            ] as never);

            // ...and a different one by the time the request connects
            const connectLookup = vi.spyOn(dns, 'lookup').mockImplementation(((
                _hostname: string,
                _options: unknown,
                callback: (
                    err: null,
                    addresses: { address: string; family: number }[],
                ) => void,
            ) => {
                callback(null, [{ address: '127.0.0.1', family: 4 }]);
            }) as never);

            await expect(
                fetchPublic(`http://${HOSTNAME}:${port}/`),
            ).rejects.toThrow(UrlError);
            expect(connectLookup).toHaveBeenCalled();
            expect(requests).toBe(0);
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
