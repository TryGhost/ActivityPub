import { type LoginTicket, OAuth2Client } from 'google-auth-library';
import type { Context as HonoContext, Next } from 'hono';

interface IdTokenVerifier {
    verifyIdToken(options: {
        idToken: string;
        audience: string;
    }): Promise<LoginTicket>;
}

export interface PubSubPushAuthConfig {
    audience: string;
    serviceAccountEmail: string;
}

export function createPubSubPushAuthMiddleware(
    config: PubSubPushAuthConfig,
    verifier: IdTokenVerifier = new OAuth2Client(),
) {
    async function findTokenProblem(
        authorization: string | undefined,
    ): Promise<string | null> {
        if (!authorization?.startsWith('Bearer ')) {
            return 'missing bearer token';
        }

        let ticket: LoginTicket;

        try {
            // Checks the signature, expiry, audience and issuer
            ticket = await verifier.verifyIdToken({
                idToken: authorization.slice('Bearer '.length),
                audience: config.audience,
            });
        } catch {
            // The library's error messages can include the token itself
            return 'invalid token';
        }

        const payload = ticket.getPayload();

        if (payload?.email !== config.serviceAccountEmail) {
            return `token for another account: ${payload?.email ?? 'no email'}`;
        }

        if (payload.email_verified !== true) {
            return 'token email not verified';
        }

        return null;
    }

    let loggedFirstPass = false;

    return async function pubSubPushAuthMiddleware(
        ctx: HonoContext,
        next: Next,
    ) {
        const problem = await findTokenProblem(ctx.req.header('authorization'));

        // Failed checks are only logged until the check is confirmed on real pushes
        if (problem) {
            ctx.get('logger').warn(
                'Pub/Sub push failed the token check: {problem}',
                { problem },
            );
        } else if (!loggedFirstPass) {
            loggedFirstPass = true;
            ctx.get('logger').info('Pub/Sub push passed the token check');
        }

        return next();
    };
}
