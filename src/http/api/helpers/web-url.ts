import { parseHttpURL } from '@/core/url';

export function webUrl(value: unknown): string | null {
    return typeof value === 'string' && parseHttpURL(value) ? value : null;
}

export function hasWebUrl(media: { url?: unknown }): boolean {
    return webUrl(media.url) !== null;
}
