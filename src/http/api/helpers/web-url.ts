import { parseHttpURL } from '@/core/url';

export function webUrl(value: unknown): string | null {
    return typeof value === 'string' && parseHttpURL(value) ? value : null;
}

export function hasWebUrl(media: unknown): boolean {
    const url =
        typeof media === 'object' && media !== null && 'url' in media
            ? media.url
            : media;

    return webUrl(url) !== null;
}
