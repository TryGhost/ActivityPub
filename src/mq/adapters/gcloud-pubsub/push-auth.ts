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
    ): Promise<{ status: 401 | 403; problem: string } | null> {
        if (!authorization?.startsWith('Bearer ')) {
            return { status: 401, problem: 'missing bearer token' };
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
            return { status: 401, problem: 'invalid token' };
        }

        const payload = ticket.getPayload();

        if (payload?.email !== config.serviceAccountEmail) {
            return {
                status: 403,
                problem: `token for another account: ${payload?.email ?? 'no email'}`,
            };
        }

        if (payload.email_verified !== true) {
            return { status: 403, problem: 'token email not verified' };
        }

        return null;
    }

    return async function pubSubPushAuthMiddleware(
        ctx: HonoContext,
        next: Next,
    ) {
        const failure = await findTokenProblem(ctx.req.header('authorization'));

        if (failure) {
            ctx.get('logger').warn(
                'Pub/Sub push failed the token check: {problem}',
                { problem: failure.problem },
            );

            return new Response(null, { status: failure.status });
        }

        return next();
    };
}
