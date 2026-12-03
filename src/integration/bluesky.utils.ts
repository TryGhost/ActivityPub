import type { Account } from '@/account/account.entity';
import { getAccountHandleHost } from '@/account/utils';

function withoutWww(host: string) {
    return host.toLowerCase().replace(/^www\./, '');
}

/**
 * Domains an account could use as its Bluesky handle, best first
 *
 * The account's fediverse handle domain comes first (`example.com` for a site
 * on `www.example.com`, or a custom webfinger domain), then the site's own
 * host when it is a different domain
 *
 * A site on `www.` only gets its root domain, so the Bluesky handle matches
 * the fediverse handle. If the root domain is taken, the publisher frees it
 * rather than getting the `www.` host as a different handle
 */
export function getDomainHandleCandidates(
    account: Pick<Account, 'apId' | 'webfingerHost'>,
): string[] {
    const handleDomain = withoutWww(getAccountHandleHost(account));
    const siteHost = account.apId.hostname.toLowerCase();

    if (withoutWww(siteHost) === handleDomain) {
        return [handleDomain];
    }

    return [handleDomain, siteHost];
}
