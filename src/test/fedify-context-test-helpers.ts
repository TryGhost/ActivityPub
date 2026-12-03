import { vi } from 'vitest';

/**
 * Mock for FedifyContext.getObjectUri that derives stable
 * `https://example.com/<type>/<id>` URLs from the object class
 */
export function mockGetObjectUri() {
    return vi
        .fn()
        .mockImplementation(
            (object: { name: string }, { id }: { id: string }) =>
                new URL(
                    `https://example.com/${object.name.toLowerCase()}/${id}`,
                ),
        );
}

/**
 * Document loader that answers every request with the given actor, as a
 * remote server that redirects its actor URL to another actor would
 */
export function redirectingDocumentLoader(actor: { id: string; type: string }) {
    return async (_url: string) => ({
        contextUrl: null,
        documentUrl: actor.id,
        document: {
            '@context': 'https://www.w3.org/ns/activitystreams',
            preferredUsername: 'redirected',
            inbox: `${actor.id}/inbox`,
            ...actor,
        },
    });
}
