import type { Context as HonoContext, Next } from 'hono';

export function parseBlockedDomains(value: string | undefined): string[] {
    return (value ?? '')
        .split(',')
        .map((domain) => domain.trim().toLowerCase().replace(/\.$/, ''))
        .filter((domain) => domain !== '');
}

function isBlocked(url: URL | null, blockedDomains: string[]): boolean {
    const hostname = url?.hostname.replace(/\.$/, '');

    return blockedDomains.some(
        (domain) => hostname === domain || hostname?.endsWith(`.${domain}`),
    );
}

function createBlockedResponse(): Response {
    return new Response(
        JSON.stringify({
            error: 'Forbidden',
            code: 'HOST_BLOCKED',
        }),
        {
            status: 403,
            headers: {
                'Content-Type': 'application/json',
            },
        },
    );
}

/**
 * Rejects requests for a blocked host
 *
 * This must run before the role middleware, which fetches the host's key set
 */
export function createBlockedSiteMiddleware(blockedDomains: string[]) {
    return async function blockedSiteMiddleware(ctx: HonoContext, next: Next) {
        const host = ctx.req.header('host');

        if (!host || !isBlocked(URL.parse(`https://${host}`), blockedDomains)) {
            return next();
        }

        ctx.get('logger').warn('Rejected request for blocked host {host}', {
            host,
        });

        return createBlockedResponse();
    };
}

/**
 * Rejects activities signed with a key on a blocked host
 *
 * This must run before Fedify, which fetches the key
 */
export function createBlockedSenderMiddleware(blockedDomains: string[]) {
    return async function blockedSenderMiddleware(
        ctx: HonoContext,
        next: Next,
    ) {
        // Draft signatures name the key in `Signature`, RFC 9421 ones in
        // `Signature-Input`
        const signatures = [
            ctx.req.header('signature'),
            ctx.req.header('signature-input'),
        ].join();

        for (const [, keyId] of signatures.matchAll(/keyid="([^"]+)"/gi)) {
            if (isBlocked(URL.parse(keyId), blockedDomains)) {
                // The service that handles most deliveries only logs errors
                ctx.get('logger').error(
                    'Rejected activity from blocked host: {keyId}',
                    { keyId },
                );

                return createBlockedResponse();
            }
        }

        return next();
    };
}
