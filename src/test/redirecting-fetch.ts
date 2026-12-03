/**
 * A stand-in for `fetch()` where `from` redirects to `to`, which serves `body`
 *
 * Follows the redirect the way `fetch()` does unless the request asks for
 * `redirect: 'manual'`, and records every URL the "network" saw in
 * `requested`, so tests can check whether `to` was ever requested
 */
export function redirectingFetch(from: string, to: string, body: unknown) {
    const requested: string[] = [];

    async function fetch(
        input: string | URL | Request,
        init?: RequestInit,
    ): Promise<Response> {
        const request = new Request(input, init);
        let url = request.url;

        for (;;) {
            requested.push(url);

            if (url !== from) {
                return Response.json(body);
            }

            if (request.redirect === 'manual') {
                return new Response(null, {
                    status: 302,
                    headers: { location: to },
                });
            }

            url = to;
        }
    }

    return { fetch, requested };
}
