import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getSiteSettings } from '@/helpers/ghost';

describe('getSiteSettings', () => {
    const host = 'example.com';

    beforeEach(() => {
        vi.stubGlobal('fetch', vi.fn());
    });

    afterEach(() => {
        vi.unstubAllGlobals();
    });

    function serve(settings: unknown) {
        vi.mocked(fetch).mockResolvedValue(Response.json(settings));
    }

    it('should retrieve settings from Ghost', async () => {
        const settings = {
            site: {
                description: 'foo',
                title: 'bar',
                icon: 'https://example.com/baz.png',
                cover_image: 'https://example.com/qux.png',
                site_uuid: 'e604ed82-188c-4f55-a5ce-9ebfb4184970',
                url: 'https://example.com/',
            },
        };

        serve(settings);

        const result = await getSiteSettings(host);

        expect(result).toEqual(settings);
        expect(fetch).toHaveBeenCalledTimes(1);
        expect(new Request(vi.mocked(fetch).mock.calls[0][0]).url).toBe(
            `https://${host}/ghost/api/admin/site/`,
        );
    });

    it('sets the site description to null if missing', async () => {
        serve({
            site: {
                title: 'bar',
                icon: 'https://example.com/baz.png',
                cover_image: 'https://example.com/qux.png',
                site_uuid: 'e604ed82-188c-4f55-a5ce-9ebfb4184970',
                url: 'https://example.com/',
            },
        });

        const result = await getSiteSettings(host);

        expect(result).toEqual({
            site: {
                description: null,
                title: 'bar',
                icon: 'https://example.com/baz.png',
                cover_image: 'https://example.com/qux.png',
                site_uuid: 'e604ed82-188c-4f55-a5ce-9ebfb4184970',
                url: 'https://example.com/',
            },
        });
    });

    it('sets the site icon to null if missing', async () => {
        serve({
            site: {
                description: 'foo',
                title: 'bar',
                cover_image: 'https://example.com/qux.png',
                site_uuid: 'e604ed82-188c-4f55-a5ce-9ebfb4184970',
                url: 'https://example.com/',
            },
        });

        const result = await getSiteSettings(host);

        expect(result).toEqual({
            site: {
                description: 'foo',
                title: 'bar',
                icon: null,
                cover_image: 'https://example.com/qux.png',
                site_uuid: 'e604ed82-188c-4f55-a5ce-9ebfb4184970',
                url: 'https://example.com/',
            },
        });
    });

    it('sets the site title to domain name if missing', async () => {
        serve({
            site: {
                description: 'foo',
                icon: 'https://example.com/baz.png',
                cover_image: 'https://example.com/qux.png',
                site_uuid: 'e604ed82-188c-4f55-a5ce-9ebfb4184970',
                url: 'https://example.com/',
            },
        });

        const result = await getSiteSettings(host);

        expect(result).toEqual({
            site: {
                description: 'foo',
                title: 'example.com',
                icon: 'https://example.com/baz.png',
                cover_image: 'https://example.com/qux.png',
                site_uuid: 'e604ed82-188c-4f55-a5ce-9ebfb4184970',
                url: 'https://example.com/',
            },
        });
    });

    it('sets the site cover image to null if missing', async () => {
        serve({
            site: {
                description: 'foo',
                title: 'bar',
                icon: 'https://example.com/baz.png',
                site_uuid: 'e604ed82-188c-4f55-a5ce-9ebfb4184970',
                url: 'https://example.com/',
            },
        });

        const result = await getSiteSettings(host);

        expect(result).toEqual({
            site: {
                description: 'foo',
                title: 'bar',
                icon: 'https://example.com/baz.png',
                cover_image: null,
                site_uuid: 'e604ed82-188c-4f55-a5ce-9ebfb4184970',
                url: 'https://example.com/',
            },
        });
    });

    it('sets the site uuid to null if missing', async () => {
        serve({
            site: {
                description: 'foo',
                title: 'bar',
                icon: 'https://example.com/baz.png',
                cover_image: 'https://example.com/qux.png',
                url: 'https://example.com/',
            },
        });

        const result = await getSiteSettings(host);

        expect(result).toEqual({
            site: {
                description: 'foo',
                title: 'bar',
                icon: 'https://example.com/baz.png',
                cover_image: 'https://example.com/qux.png',
                site_uuid: null,
                url: 'https://example.com/',
            },
        });
    });

    it('sets the site url to null if missing', async () => {
        serve({
            site: {
                description: 'foo',
                title: 'bar',
                icon: 'https://example.com/baz.png',
                cover_image: 'https://example.com/qux.png',
                site_uuid: 'e604ed82-188c-4f55-a5ce-9ebfb4184970',
            },
        });

        const result = await getSiteSettings(host);

        expect(result).toEqual({
            site: {
                description: 'foo',
                title: 'bar',
                icon: 'https://example.com/baz.png',
                cover_image: 'https://example.com/qux.png',
                site_uuid: 'e604ed82-188c-4f55-a5ce-9ebfb4184970',
                url: null,
            },
        });
    });
});
