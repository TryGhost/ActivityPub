/**
 * Environments that run over plain http (local development and CI). Code that
 * follows the request scheme (e.g. the JWKS lookup in the role middleware)
 * relies on requests staying http in these environments, and the serve
 * boundary must not force the scheme to https for them (see
 * `createFetchHandler`).
 *
 * Every other environment — including an unset or unrecognised `NODE_ENV` —
 * is treated as being served over https, matching the canonical account URLs
 * which are always created with an https scheme
 * (`AccountService.createInternalAccount`).
 */
const LOCAL_ENVIRONMENTS = ['development', 'testing'];

export function isLocalEnvironment(environment: string | undefined): boolean {
    return LOCAL_ENVIRONMENTS.includes(environment || '');
}

/**
 * Whether outbound requests may reach private addresses (loopback, link-local,
 * RFC 1918...). Only local environments may opt in, as their services (e.g.
 * Wiremock in the e2e tests) live on private addresses.
 */
export function allowPrivateAddress(): boolean {
    return (
        process.env.ALLOW_PRIVATE_ADDRESS === 'true' &&
        isLocalEnvironment(process.env.NODE_ENV)
    );
}
