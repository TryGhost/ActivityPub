import { parseHttpURL } from '@/core/url';

export function webUrl(value: unknown): string | null {
    return typeof value === 'string' && parseHttpURL(value) ? value : null;
}
