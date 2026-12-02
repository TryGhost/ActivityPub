import {
    afterEach,
    beforeEach,
    describe,
    expect,
    it,
    type Mock,
    vi,
} from 'vitest';

import type * as VocabRuntime from '@fedify/vocab-runtime';
import { UrlError, validatePublicUrl } from '@fedify/vocab-runtime';
import type { Logger } from '@logtape/logtape';

import { TagPageService } from '@/post/tag-page.service';

vi.mock('@fedify/vocab-runtime', async (importOriginal) => {
    const original = await importOriginal<typeof VocabRuntime>();

    return {
        ...original,
        validatePublicUrl: vi.fn(),
    };
});

describe('TagPageService', () => {
    const siteUrl = new URL('https://example.com/blog/');
    let fetchMock: Mock<(url: URL) => Promise<Response>>;
    let service: TagPageService;

    beforeEach(() => {
        fetchMock = vi.fn(async (url: URL) => {
            const status = url.pathname === '/blog/tag/coffee/' ? 200 : 404;

            return new Response(null, { status });
        });
        vi.stubGlobal('fetch', fetchMock);
        vi.mocked(validatePublicUrl).mockResolvedValue(undefined);

        service = new TagPageService(
            { warn: vi.fn() } as unknown as Logger,
            false,
        );
    });

    afterEach(() => {
        vi.unstubAllGlobals();
        vi.useRealTimers();
    });

    it('returns the hashtags whose tag page exists', async () => {
        const result = await service.getHashtagsWithTagPage(siteUrl, [
            'coffee',
            'tea',
        ]);

        expect(result).toEqual(new Set(['coffee']));
        expect(fetchMock).toHaveBeenCalledWith(
            new URL('https://example.com/blog/tag/coffee/'),
            expect.objectContaining({ method: 'HEAD' }),
        );
        expect(fetchMock).toHaveBeenCalledWith(
            new URL('https://example.com/blog/tag/tea/'),
            expect.objectContaining({ method: 'HEAD' }),
        );
    });

    it('requests each tag page once while it is cached', async () => {
        await Promise.all([
            service.getHashtagsWithTagPage(siteUrl, ['coffee', 'tea']),
            service.getHashtagsWithTagPage(siteUrl, ['coffee']),
        ]);
        const result = await service.getHashtagsWithTagPage(siteUrl, [
            'coffee',
            'tea',
        ]);

        expect(result).toEqual(new Set(['coffee']));
        expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it('requests a tag page again once the cached result expires', async () => {
        vi.useFakeTimers();

        await service.getHashtagsWithTagPage(siteUrl, ['tea']);

        vi.advanceTimersByTime(14 * 60 * 1000);
        await service.getHashtagsWithTagPage(siteUrl, ['tea']);
        expect(fetchMock).toHaveBeenCalledTimes(1);

        vi.advanceTimersByTime(2 * 60 * 1000);
        await service.getHashtagsWithTagPage(siteUrl, ['tea']);
        expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it('does not link or cache a tag page that could not be requested', async () => {
        fetchMock.mockRejectedValueOnce(new Error('timeout'));

        const failed = await service.getHashtagsWithTagPage(siteUrl, [
            'coffee',
        ]);
        const retried = await service.getHashtagsWithTagPage(siteUrl, [
            'coffee',
        ]);

        expect(failed).toEqual(new Set());
        expect(retried).toEqual(new Set(['coffee']));
        expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it.each([429, 503])(
        'does not cache a tag page that answered with %i',
        async (status) => {
            fetchMock.mockResolvedValueOnce(new Response(null, { status }));

            const failed = await service.getHashtagsWithTagPage(siteUrl, [
                'coffee',
            ]);
            const retried = await service.getHashtagsWithTagPage(siteUrl, [
                'coffee',
            ]);

            expect(failed).toEqual(new Set());
            expect(retried).toEqual(new Set(['coffee']));
            expect(fetchMock).toHaveBeenCalledTimes(2);
        },
    );

    it('does not link a tag page that redirects', async () => {
        fetchMock.mockResolvedValueOnce(
            new Response(null, {
                status: 301,
                headers: { Location: 'http://10.0.0.1/' },
            }),
        );

        const result = await service.getHashtagsWithTagPage(siteUrl, [
            'coffee',
        ]);

        expect(result).toEqual(new Set());
        expect(fetchMock).toHaveBeenCalledWith(
            new URL('https://example.com/blog/tag/coffee/'),
            expect.objectContaining({ redirect: 'manual' }),
        );
    });

    it('does not request a tag page at a private address', async () => {
        vi.mocked(validatePublicUrl).mockRejectedValueOnce(
            new UrlError('Invalid or private address: 10.0.0.1'),
        );

        const result = await service.getHashtagsWithTagPage(siteUrl, [
            'coffee',
        ]);

        expect(result).toEqual(new Set());
        expect(validatePublicUrl).toHaveBeenCalledWith(
            'https://example.com/blog/tag/coffee/',
        );
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('does not wait for an address validation that stalls', async () => {
        vi.mocked(validatePublicUrl).mockReturnValueOnce(
            new Promise<void>(() => {}),
        );

        const result = await service.getHashtagsWithTagPage(siteUrl, [
            'coffee',
        ]);

        expect(result).toEqual(new Set());
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('limits the number of tag pages requested at once', async () => {
        let active = 0;
        let maxActive = 0;

        fetchMock.mockImplementation(async () => {
            active++;
            maxActive = Math.max(maxActive, active);
            await new Promise((resolve) => setTimeout(resolve, 5));
            active--;

            return new Response(null, { status: 200 });
        });

        const hashtags = Array.from({ length: 20 }, (_, i) => `tag${i}`);
        const result = await service.getHashtagsWithTagPage(siteUrl, hashtags);

        expect(result).toEqual(new Set(hashtags));
        expect(maxActive).toBeGreaterThan(1);
        expect(maxActive).toBeLessThanOrEqual(5);
    });
});
