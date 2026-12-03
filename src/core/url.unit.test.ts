import { describe, expect, it } from 'vitest';

import { parseHttpURL } from '@/core/url';

describe('parseHttpURL', () => {
    it('returns a URL for http and https input', () => {
        expect(parseHttpURL('http://example.com/a')?.href).toBe(
            'http://example.com/a',
        );
        expect(parseHttpURL('https://example.com/a')?.href).toBe(
            'https://example.com/a',
        );
    });

    it.each([
        'javascript:alert(1)',
        'data:text/html,<p>hi</p>',
        'vbscript:msgbox(1)',
        'ftp://example.com/file',
    ])('returns null for %s', (input) => {
        expect(parseHttpURL(input)).toBeNull();
    });

    it.each(['', 'not a url', null, undefined])(
        'returns null for unparseable input %s',
        (input) => {
            expect(parseHttpURL(input)).toBeNull();
        },
    );
});
