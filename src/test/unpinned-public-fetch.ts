import { validatePublicUrl } from '@fedify/vocab-runtime';
import type * as fedifyInternal from '@fedify/vocab-runtime/internal';

/**
 * A stand-in for `@fedify/vocab-runtime/internal` where `openPublicFetch`
 * checks the URL with `validatePublicUrl` and then requests it with the
 * global `fetch()`, so tests can stub both
 *
 * Use as the factory of `vi.mock('@fedify/vocab-runtime/internal', ...)`
 */
export async function unpinnedPublicFetch(
    importOriginal: () => Promise<typeof fedifyInternal>,
): Promise<typeof fedifyInternal> {
    const original = await importOriginal();

    return {
        ...original,
        openPublicFetch: async (url) => {
            await validatePublicUrl(String(url));

            return original.openDirectFetch(url);
        },
    };
}
