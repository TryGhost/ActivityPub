import { describe, expect, it } from 'vitest';

import { createFetchHandler } from './fetch-handler';

async function dispatch(environment: string | undefined, request: Request) {
    let receivedRequest: Request | undefined;

    const fetch = createFetchHandler(environment, (request: Request) => {
        receivedRequest = request;
        return new Response();
    });

    await fetch(request);

    if (!receivedRequest) {
        throw new Error('Expected the wrapped fetch to be called');
    }

    return receivedRequest;
}

describe('createFetchHandler', () => {
    for (const environment of ['staging', 'production']) {
        it(`should force an https request URL in ${environment} when x-forwarded-proto is missing`, async () => {
            const request = await dispatch(
                environment,
                new Request('http://example.com/foo'),
            );

            expect(request.url).toBe('https://example.com/foo');
        });

        it(`should force an https request URL in ${environment} when x-forwarded-proto is http`, async () => {
            const request = await dispatch(
                environment,
                new Request('http://example.com/foo', {
                    headers: {
                        'x-forwarded-proto': 'http',
                    },
                }),
            );

            expect(request.url).toBe('https://example.com/foo');
        });
    }

    it('should force an https request URL when NODE_ENV is unset or unrecognised', async () => {
        for (const environment of [undefined, '', 'prod']) {
            const request = await dispatch(
                environment,
                new Request('http://example.com/foo'),
            );

            expect(request.url).toBe('https://example.com/foo');
        }
    });

    for (const environment of ['development', 'testing']) {
        it(`should keep an http request URL in ${environment}`, async () => {
            const request = await dispatch(
                environment,
                new Request('http://example.com/foo'),
            );

            expect(request.url).toBe('http://example.com/foo');
        });

        it(`should still honour x-forwarded-proto in ${environment}`, async () => {
            const request = await dispatch(
                environment,
                new Request('http://example.com/foo', {
                    headers: {
                        'x-forwarded-proto': 'https',
                    },
                }),
            );

            expect(request.url).toBe('https://example.com/foo');
        });
    }

    it('should apply x-forwarded-host to the request URL', async () => {
        const request = await dispatch(
            'production',
            new Request('http://internal.host/foo', {
                headers: {
                    'x-forwarded-host': 'example.com',
                },
            }),
        );

        expect(request.url).toBe('https://example.com/foo');
    });

    it('should pass a mixed-case host through', async () => {
        const request = await dispatch(
            'production',
            new Request('http://internal.host/foo', {
                headers: {
                    'x-forwarded-host': 'Example.com',
                },
            }),
        );

        expect(request.url).toBe('https://example.com/foo');
    });

    for (const [description, headers] of [
        ['a non-ascii x-forwarded-host', { 'x-forwarded-host': 'exämple.com' }],
        [
            'an x-forwarded-host that is not a host',
            { 'x-forwarded-host': '/example.net' },
        ],
        ['a non-ascii host', { host: 'exämple.com' }],
    ] as const) {
        it(`should reject a request with ${description}`, async () => {
            let called = false;
            const fetch = createFetchHandler('production', () => {
                called = true;
                return new Response();
            });

            const response = await fetch(
                new Request('http://exämple.com/foo', { headers }),
            );

            expect(response.status).toBe(400);
            expect(called).toBe(false);
        });
    }

    it('should force the accept header in every environment', async () => {
        for (const environment of ['development', 'production']) {
            const request = await dispatch(
                environment,
                new Request('http://example.com/foo', {
                    headers: {
                        accept: 'text/html',
                    },
                }),
            );

            expect(request.headers.get('accept')).toBe(
                'application/activity+json',
            );
        }
    });
});
