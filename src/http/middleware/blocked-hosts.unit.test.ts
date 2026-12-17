import { describe, expect, it, vi } from 'vitest';

import { Hono } from 'hono';

import {
    createBlockedSenderMiddleware,
    createBlockedSiteMiddleware,
    parseBlockedDomains,
} from './blocked-hosts';

const blockedDomains = ['tunnel.example', 'inspector.example'];

function createApp(domains = blockedDomains) {
    const logger = { warn: vi.fn(), error: vi.fn() };
    const handler = vi.fn();
    const app = new Hono<{ Variables: { logger: typeof logger } }>();

    app.use(async (c, next) => {
        c.set('logger', logger);
        await next();
    });
    app.use('/inbox/*', createBlockedSenderMiddleware(domains));
    app.use(createBlockedSiteMiddleware(domains));
    app.all('*', (c) => {
        handler();
        return c.text('handled');
    });

    return { app, handler, logger };
}

describe('parseBlockedDomains', () => {
    it('blocks nothing when the list is not set', () => {
        expect(parseBlockedDomains(undefined)).toEqual([]);
        expect(parseBlockedDomains('')).toEqual([]);
    });

    it('ignores whitespace, case, trailing dots and empty entries', () => {
        expect(
            parseBlockedDomains(' Tunnel.example, ,inspector.example.,'),
        ).toEqual(['tunnel.example', 'inspector.example']);
    });
});

describe('createBlockedSiteMiddleware', () => {
    it.each([
        'tunnel.example',
        'random-words.tunnel.example',
        'a.b.tunnel.example',
        'RANDOM.Tunnel.Example',
        'random.tunnel.example.',
        'random.tunnel.example:8443',
        'random.tunnel.example.:8443',
        'inspector.example',
    ])('rejects a request for %s', async (host) => {
        const { app, handler, logger } = createApp();

        const res = await app.request('/site', { headers: { host } });

        expect(res.status).toBe(403);
        expect(await res.json()).toEqual({
            error: 'Forbidden',
            code: 'HOST_BLOCKED',
        });
        expect(handler).not.toHaveBeenCalled();
        expect(logger.warn).toHaveBeenCalledTimes(1);
    });

    it.each([
        'site.example',
        'nottunnel.example',
        'tunnel.example.com',
        'not a host',
    ])('handles a request for %s', async (host) => {
        const { app, handler } = createApp();

        const res = await app.request('/site', { headers: { host } });

        expect(res.status).toBe(200);
        expect(handler).toHaveBeenCalledTimes(1);
    });

    it('handles every request when no domains are blocked', async () => {
        const { app, handler } = createApp([]);

        const res = await app.request('/site', {
            headers: { host: 'random.tunnel.example' },
        });

        expect(res.status).toBe(200);
        expect(handler).toHaveBeenCalledTimes(1);
    });
});

describe('createBlockedSenderMiddleware', () => {
    async function deliver(headers: Record<string, string>) {
        const { app, handler, logger } = createApp();

        const res = await app.request('/inbox/index', {
            method: 'POST',
            headers: { host: 'site.example', ...headers },
        });

        return { handler, logger, res };
    }

    it.each<Record<string, string>>([
        {
            signature:
                'keyId="https://random.tunnel.example/actor#main-key",algorithm="rsa-sha256",headers="(request-target) host date",signature="c2ln"',
        },
        {
            'signature-input':
                'sig1=("@method" "@target-uri");created=1;keyid="https://random.tunnel.example/actor#main-key"',
            signature: 'sig1=:c2ln:',
        },
    ])(
        'rejects an activity signed with a key on a blocked host',
        async (headers) => {
            const { handler, logger, res } = await deliver(headers);

            expect(res.status).toBe(403);
            expect(handler).not.toHaveBeenCalled();
            expect(logger.error).toHaveBeenCalledTimes(1);
            expect(logger.error).toHaveBeenCalledWith(
                'Rejected activity from blocked host: {keyId}',
                { keyId: 'https://random.tunnel.example/actor#main-key' },
            );
        },
    );

    it.each<Record<string, string>>([
        {},
        { signature: 'keyId="https://remote.example/actor#main-key"' },
        { signature: 'keyId="not a url"' },
        { signature: 'malformed' },
    ])('handles other activities', async (headers) => {
        const { handler, logger, res } = await deliver(headers);

        expect(res.status).toBe(200);
        expect(handler).toHaveBeenCalledTimes(1);
        expect(logger.error).not.toHaveBeenCalled();
    });
});
