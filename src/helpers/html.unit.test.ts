import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import doSanitizeHtml from 'sanitize-html';

import {
    canonicalScriptSrc,
    normalizePlainText,
    sanitizeHtmlForStorage,
} from '@/helpers/html';

vi.mock('sanitize-html');

describe('canonicalScriptSrc', () => {
    const allowedHosts = ['embeds.test'];

    it('matches the canonical hostname and returns the canonical URL', () => {
        expect(
            canonicalScriptSrc('https://EMBEDS.test:443/widget', allowedHosts),
        ).toBe('https://embeds.test/widget');
    });

    it.each([
        'https://other.test/widget',
        'https://media.embeds.test/widget',
        'http://embeds.test/widget',
        'https://embeds.test:8443/widget',
        '/widget',
        undefined,
    ])('rejects sources outside the host policy: %s', (src) => {
        expect(canonicalScriptSrc(src, allowedHosts)).toBeUndefined();
    });
});

describe('sanitizeHtmlForStorage', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it('should return the provided content sanitized of any HTML', () => {
        const unsanitizedContent = 'unsanitized content';
        const sanitizedContent = 'sanitized content';

        vi.mocked(doSanitizeHtml).mockReturnValue(sanitizedContent);

        expect(sanitizeHtmlForStorage(unsanitizedContent)).toEqual(
            sanitizedContent,
        );
    });

    it('should do nothing if content is empty', () => {
        const content = '';

        expect(sanitizeHtmlForStorage(content)).toEqual(content);
        expect(doSanitizeHtml).not.toHaveBeenCalled();
    });

    it('should only allow scripts from allowed domains', async () => {
        // Clear the mock and let the real implementation take over
        vi.doUnmock('sanitize-html');
        vi.resetModules();

        // Dynamically import the modules again to get fresh copies
        await import('sanitize-html');
        const { sanitizeHtmlForStorage: realSanitizeHtml } = await import(
            './html'
        );

        const content = [
            '<script src="https://bad.com/script.js"></script>',
            '<script src="https://platform.twitter.com/widgets.js"></script>',
            '<script src="https://platform.x.com/widgets.js"></script>',
            '<p>Hello, world!</p>',
        ];

        const result = realSanitizeHtml(content.join(''));

        expect(result).toEqual(content.slice(1).join(''));

        // Restore the mock for subsequent tests
        vi.doMock('sanitize-html');
        vi.resetModules();
    });

    it('should keep styles, classes and ids', async () => {
        vi.doUnmock('sanitize-html');
        vi.resetModules();

        const { sanitizeHtmlForStorage: realSanitizeHtml } = await import(
            './html'
        );

        const content =
            '<div class="kg-card kg-signup-card" style="display:none"><h2 id="intro" class="kg-signup-card-heading" style="color:#fff">Intro</h2></div>';

        expect(realSanitizeHtml(content)).toEqual(content);

        vi.doMock('sanitize-html');
        vi.resetModules();
    });
});

describe('sanitizeHtmlForInline', () => {
    let sanitizeHtmlForInline: (content: string) => string;

    beforeEach(async () => {
        vi.doUnmock('sanitize-html');
        vi.resetModules();

        ({ sanitizeHtmlForInline } = await import('./html'));
    });

    afterEach(() => {
        vi.doMock('sanitize-html');
        vi.resetModules();
    });

    it('should remove styles and ids', () => {
        const content =
            '<p id="intro" style="color:red">Hello <a href="https://example.com" style="font-weight:bold" title="Example">world</a></p>';

        expect(sanitizeHtmlForInline(content)).toEqual(
            '<p>Hello <a href="https://example.com" title="Example">world</a></p>',
        );
    });

    it('should remove classes that are not allowed', () => {
        expect(
            sanitizeHtmlForInline(
                '<a href="https://example.com" class="button primary">link</a><div class="kg-card"><p class="lead">text</p></div>',
            ),
        ).toEqual(
            '<a href="https://example.com">link</a><div><p>text</p></div>',
        );
    });

    it('should keep mention and hashtag links', () => {
        const content =
            '<p><span class="h-card"><a href="https://example.com/@alice" class="u-url mention" data-profile="@alice@example.com">@<span>alice</span></a></span> <a href="https://example.com/tags/ghost" class="mention hashtag" rel="tag">#<span>ghost</span></a></p>';

        expect(sanitizeHtmlForInline(content)).toEqual(content);
    });

    it('should keep the classes used to shorten links', () => {
        const content =
            '<a href="https://example.com/a/long/path"><span class="invisible">https://</span><span class="ellipsis">example.com/a</span><span class="invisible">/long/path</span></a>';

        expect(sanitizeHtmlForInline(content)).toEqual(content);
    });

    it('should keep pixel sizes on images', () => {
        expect(
            sanitizeHtmlForInline(
                '<img src="https://example.com/sticker.gif" style="width:24px;height:24px;object-fit:contain;vertical-align:middle" />',
            ),
        ).toEqual(
            '<img src="https://example.com/sticker.gif" style="width:24px;height:24px" />',
        );
    });

    it('should remove other sizes from images', () => {
        expect(
            sanitizeHtmlForInline(
                '<img src="https://example.com/image.jpg" style="width:50em;height:1000px" />',
            ),
        ).toEqual('<img src="https://example.com/image.jpg" />');
    });

    it('should remove pixel sizes from other elements', () => {
        expect(
            sanitizeHtmlForInline(
                '<a href="https://example.com" style="width:24px;height:24px">link</a>',
            ),
        ).toEqual('<a href="https://example.com">link</a>');
    });
});

describe('sanitizeProfileHtml', () => {
    let sanitizeProfileHtml: (content: string) => string;

    beforeEach(async () => {
        vi.doUnmock('sanitize-html');
        vi.resetModules();

        ({ sanitizeProfileHtml } = await import('./html'));
    });

    afterEach(() => {
        vi.doMock('sanitize-html');
        vi.resetModules();
    });

    it('should do nothing if content is empty', () => {
        expect(sanitizeProfileHtml('')).toEqual('');
    });

    it('should keep text, line breaks and basic formatting', () => {
        const content =
            '<p>Hello <strong>world</strong><br />second <em>line</em></p>';

        expect(sanitizeProfileHtml(content)).toEqual(content);
    });

    it('should force links to open safely in a new tab', () => {
        expect(
            sanitizeProfileHtml(
                '<a href="https://example.com/me" rel="me">example.com/me</a>',
            ),
        ).toEqual(
            '<a href="https://example.com/me" rel="nofollow noopener noreferrer" target="_blank">example.com/me</a>',
        );
    });

    it.each([
        'javascript:alert(1)',
        'data:text/html,<script>alert(1)</script>',
        '//example.com/protocol-relative',
    ])('should remove the href %s', (href) => {
        expect(sanitizeProfileHtml(`<a href="${href}">link</a>`)).toEqual(
            '<a rel="nofollow noopener noreferrer" target="_blank">link</a>',
        );
    });

    it('should only keep the classes used to display fediverse links', () => {
        expect(
            sanitizeProfileHtml(
                '<a href="https://example.com" class="mention other"><span class="invisible other">https://</span><span class="ellipsis">example.com</span></a>',
            ),
        ).toEqual(
            '<a href="https://example.com" class="mention" rel="nofollow noopener noreferrer" target="_blank"><span class="invisible">https://</span><span class="ellipsis">example.com</span></a>',
        );
    });

    it('should remove style, id and event handler attributes', () => {
        expect(
            sanitizeProfileHtml(
                '<p id="intro" style="color:red" onclick="alert(1)">Hello</p>',
            ),
        ).toEqual('<p>Hello</p>');
    });

    it.each([
        '<script>alert(1)</script>',
        '<script src="https://platform.twitter.com/widgets.js"></script>',
        '<style>p{color:red}</style>',
        '<svg xmlns="http://www.w3.org/2000/svg"><style>p{color:red}</style></svg>',
        '<img src="x" onerror="alert(1)">',
        '<iframe src="https://example.com"></iframe>',
        '<input type="hidden" name="a" value="b">',
        '<button type="submit" formaction="/example"></button>',
        '<form action="/example" method="post"></form>',
    ])('should remove %s entirely', (content) => {
        expect(sanitizeProfileHtml(content)).toEqual('');
    });

    it('should remove disallowed elements along with their children', () => {
        const content = [
            '<svg xmlns="http://www.w3.org/2000/svg"><style>p{color:red}</style></svg>',
            '<form action="/example" method="post">',
            '<input type="hidden" name="a" value="b">',
            '<button type="submit"></button>',
            '</form>',
        ].join('');

        expect(sanitizeProfileHtml(content)).toEqual('');
    });
});

describe('normalizePlainText', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it('should normalize HTML content to plain text', () => {
        const content = `
            <h1>Heading 1</h1>
            <h2>Heading 2</h2>
            <h3>Heading 3</h3>
            <h4>Heading 4</h4>
            <h5>Heading 5</h5>
            <h6>Heading 6</h6>
            <a href="https://example.com">example link</a>
            <img src="https://example.com/image.jpg" alt="ignored image" />
            <script>alert('xss')</script>
            <style>body { color: red; }</style>
            <noscript>fallback content</noscript>
        `;

        expect(normalizePlainText(content)).toEqual(
            'Heading 1 Heading 2 Heading 3 Heading 4 Heading 5 Heading 6 example link',
        );
    });

    it('should preserve punctuation like ampersands and angle brackets', () => {
        expect(normalizePlainText('Q&A Session')).toEqual('Q&A Session');
        expect(normalizePlainText('AT&T')).toEqual('AT&T');
        expect(normalizePlainText('5 < 7')).toEqual('5 < 7');
    });

    it('should do nothing if content is empty', () => {
        expect(normalizePlainText('')).toEqual('');
    });
});
