import { resolveTxt } from 'node:dns/promises';

import type { Logger } from '@logtape/logtape';

import { error, ok, type Result } from '@/core/result';
import { fetchPublic } from '@/helpers/public-fetch';

export type DnsResolutionError = { type: 'dns-error'; code: string };

const DID_PATTERN = /^did:[a-z]+:[a-zA-Z0-9._:%-]+$/;

/**
 * Query parameter that asks this service for the DID it would serve for a
 * domain once the domain is claimed, to find out whether the domain routes
 * `/.well-known/atproto-did` here without claiming it
 *
 * atproto resolvers never send it, so nothing changes for them
 */
export const ATPROTO_DID_CHECK_PARAM = 'check';

// "No such record" answers - anything else (SERVFAIL, timeout, refused...)
// means we could not find out, which must not be treated as "no record"
const DNS_NO_RECORD_CODES = new Set(['ENOTFOUND', 'ENODATA']);

/**
 * Resolves atproto handles the same way atproto clients do, so we can check
 * who a domain handle points at before claiming it
 *
 * @see https://atproto.com/specs/handle
 */
export class AtprotoHandleResolver {
    constructor(private readonly logger: Logger) {}

    /**
     * Get every DID published in the `_atproto.<domain>` TXT records
     *
     * All of them are returned rather than the first one: resolvers disagree
     * on how to handle multiple records (some pick the first, some ignore
     * DNS entirely), so any record we don't recognise matters
     */
    async resolveDns(
        domain: string,
    ): Promise<Result<string[], DnsResolutionError>> {
        try {
            const records = await resolveTxt(`_atproto.${domain}`);

            return ok(
                records
                    .map((chunks) => chunks.join(''))
                    .filter((record) => record.startsWith('did='))
                    .map((record) => record.slice('did='.length).trim()),
            );
        } catch (err) {
            const code = (err as NodeJS.ErrnoException)?.code ?? 'UNKNOWN';

            if (DNS_NO_RECORD_CODES.has(code)) {
                return ok([]);
            }

            this.logger.warn('Failed to resolve atproto DNS record', {
                domain,
                code,
            });

            return error({ type: 'dns-error', code });
        }
    }

    /**
     * Get the DID served at `https://<domain>/.well-known/atproto-did`, or
     * null if there isn't one (including when the request fails)
     *
     * Redirects are followed, as atproto resolvers do, but only to HTTPS URLs
     * on public addresses: the domain is set by whoever runs the site, so it
     * must not be able to point this service at internal addresses
     *
     * With `check`, every request asks for the DID this service would serve
     * once the domain is claimed (see `ATPROTO_DID_CHECK_PARAM`)
     */
    async resolveHttps(
        domain: string,
        { check = false }: { check?: boolean } = {},
    ): Promise<string | null> {
        try {
            const response = await fetchPublic(
                `https://${domain}/.well-known/atproto-did`,
                { signal: AbortSignal.timeout(3000) },
                {
                    httpsOnly: true,
                    searchParams: check
                        ? { [ATPROTO_DID_CHECK_PARAM]: '1' }
                        : {},
                },
            );

            if (!response.ok) {
                return null;
            }

            const did = (await response.text()).trim();

            return DID_PATTERN.test(did) ? did : null;
        } catch (err) {
            this.logger.info('Failed to resolve atproto well-known DID', {
                domain,
                error: err,
            });

            return null;
        }
    }
}
