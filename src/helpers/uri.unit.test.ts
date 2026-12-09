import { describe, expect, it } from 'vitest';

import { isEqual, isUri } from '@/helpers/uri';

describe('isUri', () => {
    it('should return a boolean indicating if the provided string is a valid URI', () => {
        expect(isUri('https://example.com/user/foo')).toBe(true);
        expect(isUri('http://example.com/user/foo')).toBe(true);
        expect(isUri('://example.com/user/foo')).toBe(false);
        expect(isUri('http//example.com/user/foo')).toBe(false);
    });
});

describe('isEqual', () => {
    it('should compare string URLs correctly', () => {
        expect(isEqual('https://example.com', 'https://example.com/')).toBe(
            true,
        );
        expect(isEqual('https://example.com', 'https://example.com')).toBe(
            true,
        );
        expect(isEqual('https://example.com/', 'https://example.com/')).toBe(
            true,
        );
        expect(isEqual('https://example.com', 'https://example.org')).toBe(
            false,
        );
    });

    it('should compare URL objects correctly', () => {
        const url1 = new URL('https://example.com');
        const url2 = new URL('https://example.com/');
        const url3 = new URL('https://example.org');

        expect(isEqual(url1, url1)).toBe(true);
        expect(isEqual(url1, url2)).toBe(true);
        expect(isEqual(url2, url3)).toBe(false);
        expect(isEqual(url1, url3)).toBe(false);
    });

    it('should compare mixed URL objects and strings correctly', () => {
        const url = new URL('https://example.com');

        expect(isEqual(url, 'https://example.com/')).toBe(true);
        expect(isEqual(url, 'https://example.org')).toBe(false);
    });

    it('should handle URLs with paths', () => {
        expect(
            isEqual('https://example.com/path', 'https://example.com/path/'),
        ).toBe(true);
        expect(
            isEqual(
                'https://example.com/path',
                'https://example.com/other-path',
            ),
        ).toBe(false);
    });

    it('should ignore any number of trailing slashes', () => {
        expect(
            isEqual('https://example.com/path', 'https://example.com/path///'),
        ).toBe(true);
        expect(
            isEqual('https://example.com/path', 'https://example.com///path'),
        ).toBe(false);
    });

    it('should handle many slashes followed by other text quickly', () => {
        const value = `https://example.com/${'/'.repeat(50_000)}x`;

        const start = performance.now();
        const result = isEqual(value, 'https://example.com/x');
        const duration = performance.now() - start;

        expect(result).toBe(false);
        expect(duration).toBeLessThan(100);
    });
});
