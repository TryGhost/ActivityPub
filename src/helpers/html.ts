import { htmlToText } from 'html-to-text';
import doSanitizeHtml from 'sanitize-html';

const PIXEL_SIZE = /^\d{1,3}px$/;
const ALLOWED_SCRIPT_HOSTS = ['platform.twitter.com', 'platform.x.com'];

export function canonicalScriptSrc(
    src: string | undefined,
    allowedHosts: readonly string[],
): string | undefined {
    const url = src ? URL.parse(src) : null;
    if (
        url?.protocol !== 'https:' ||
        url.port ||
        url.username ||
        url.password ||
        !allowedHosts.includes(url.hostname)
    ) {
        return undefined;
    }

    return url.href;
}

/**
 * Sanitizes post content for storage. The result is only safe to render in an
 * isolated document, such as the article body in the Social Web reader
 */
export function sanitizeHtmlForStorage(content: string): string {
    return sanitizePostHtml(content, false);
}

/**
 * Sanitizes post content that is rendered inline in the Social Web UI, such as
 * in feeds, notifications and threads
 */
export function sanitizeHtmlForInline(content: string): string {
    return sanitizePostHtml(content, true);
}

function sanitizePostHtml(content: string, strict: boolean): string {
    if (!content) {
        return content;
    }

    return doSanitizeHtml(content, {
        allowedTags: [
            'address',
            'img',
            'article',
            'aside',
            'footer',
            'header',
            'h1',
            'h2',
            'h3',
            'h4',
            'h5',
            'h6',
            'hgroup',
            'main',
            'nav',
            'section',
            'blockquote',
            'dd',
            'div',
            'dl',
            'dt',
            'figcaption',
            'figure',
            'hr',
            'li',
            'main',
            'ol',
            'p',
            'pre',
            'ul',
            'a',
            'abbr',
            'b',
            'bdi',
            'bdo',
            'br',
            'cite',
            'code',
            'data',
            'dfn',
            'em',
            'i',
            'kbd',
            'mark',
            'q',
            'rb',
            'rp',
            'rt',
            'rtc',
            'ruby',
            's',
            'samp',
            'script',
            'small',
            'span',
            'strong',
            'sub',
            'sup',
            'time',
            'u',
            'var',
            'wbr',
            'caption',
            'col',
            'colgroup',
            'table',
            'tbody',
            'td',
            'tfoot',
            'th',
            'thead',
            'tr',
            'svg',
            'defs',
            'iframe',
            'rect',
            'polyline',
            'line',
            'circle',
            'button',
            'input',
            'path',
            'audio',
            'video',
            'center',
            'details',
            'summary',
            'picture',
            'source',
            'meter',
            'progress',
            'del',
            'ins',
            'fieldset',
            'legend',
            'label',
            'noscript',
            'marquee',
        ],
        allowedClasses: strict
            ? {
                  a: ['mention', 'hashtag', 'u-url'],
                  span: ['invisible', 'ellipsis', 'h-card'],
              }
            : {
                  '*': false,
              },
        allowedStyles: strict
            ? { img: { width: [PIXEL_SIZE], height: [PIXEL_SIZE] } }
            : undefined,
        allowedAttributes: {
            // Global attributes
            '*': strict
                ? ['title', 'lang', 'dir', 'tabindex']
                : ['id', 'class', 'title', 'lang', 'dir', 'tabindex', 'style'],

            // Specific HTML elements
            a: [
                'href',
                'target',
                'rel',
                'download',
                'hreflang',
                'type',
                'data-profile',
            ],
            img: [
                'src',
                'srcset',
                'alt',
                'title',
                'width',
                'height',
                'loading',
                ...(strict ? ['style'] : []),
            ],
            audio: ['src', 'autoplay', 'controls', 'loop', 'muted', 'preload'],
            video: [
                'src',
                'autoplay',
                'controls',
                'loop',
                'muted',
                'preload',
                'poster',
                'width',
                'height',
            ],
            button: [
                'type',
                'disabled',
                'form',
                'formaction',
                'formenctype',
                'formmethod',
                'formnovalidate',
                'formtarget',
                'name',
                'value',
            ],
            input: [
                'type',
                'accept',
                'alt',
                'autocomplete',
                'autofocus',
                'checked',
                'disabled',
                'form',
                'formaction',
                'formenctype',
                'formmethod',
                'formnovalidate',
                'formtarget',
                'list',
                'max',
                'maxlength',
                'min',
                'minlength',
                'multiple',
                'name',
                'pattern',
                'placeholder',
                'readonly',
                'required',
                'size',
                'src',
                'step',
                'value',
            ],
            table: ['border', 'cellpadding', 'cellspacing'],
            td: ['colspan', 'rowspan', 'headers'],
            th: ['colspan', 'rowspan', 'headers', 'scope'],

            // SVG elements
            svg: [
                'viewBox',
                'width',
                'height',
                'viewbox',
                'preserveAspectRatio',
                'xmlns',
            ],
            circle: ['cx', 'cy', 'r', 'fill', 'stroke', 'stroke-width'],
            rect: [
                'x',
                'y',
                'width',
                'height',
                'rx',
                'ry',
                'fill',
                'stroke',
                'stroke-width',
            ],
            line: ['x1', 'y1', 'x2', 'y2', 'stroke', 'stroke-width'],
            polyline: ['points', 'fill', 'stroke', 'stroke-width'],
            path: ['d', 'fill', 'stroke', 'stroke-width'],
            text: ['x', 'y', 'font-family', 'font-size', 'fill'],
            g: ['transform'],
            defs: [],
            style: ['type'],
            iframe: [
                'src',
                'width',
                'height',
                'frameborder',
                'allowfullscreen',
            ],
            script: ['src', 'async', 'charset'],

            // Newly added elements
            details: ['open'],
            summary: [],
            picture: [],
            source: ['src', 'srcset', 'media', 'type', 'sizes'],
            meter: ['value', 'min', 'max', 'low', 'high', 'optimum'],
            progress: ['value', 'max'],
            del: ['cite', 'datetime'],
            ins: ['cite', 'datetime'],
            fieldset: ['disabled', 'form', 'name'],
            legend: [],
            label: ['for', 'form'],
            noscript: [],
            marquee: [
                'behavior',
                'direction',
                'scrollamount',
                'scrolldelay',
                'loop',
            ],
        },
        transformTags: {
            script: (tagName, attribs) => {
                const src = canonicalScriptSrc(
                    attribs.src,
                    ALLOWED_SCRIPT_HOSTS,
                );
                return {
                    tagName,
                    attribs: src ? { ...attribs, src } : {},
                    // The sanitizer writes script text verbatim unless it is replaced.
                    text: '',
                };
            },
        },
        exclusiveFilter: (frame) =>
            frame.tag === 'script' && !frame.attribs.src,
        allowedScriptHostnames: ALLOWED_SCRIPT_HOSTS,
        allowVulnerableTags: true,
    });
}

export function sanitizeProfileHtml(content: string): string {
    if (!content) {
        return content;
    }

    return doSanitizeHtml(content, {
        allowedTags: [
            'a',
            'b',
            'blockquote',
            'br',
            'code',
            'del',
            'em',
            'i',
            'li',
            'ol',
            'p',
            'pre',
            's',
            'span',
            'strong',
            'u',
            'ul',
        ],
        allowedAttributes: {
            a: ['href', 'rel', 'target'],
        },
        allowedClasses: {
            a: ['mention', 'hashtag', 'u-url'],
            span: ['invisible', 'ellipsis', 'h-card'],
        },
        allowedSchemes: ['http', 'https', 'mailto'],
        allowProtocolRelative: false,
        transformTags: {
            a: doSanitizeHtml.simpleTransform('a', {
                rel: 'nofollow noopener noreferrer',
                target: '_blank',
            }),
        },
    });
}

export function normalizePlainText(content: string): string {
    if (!content) {
        return content;
    }

    const text = htmlToText(content, {
        wordwrap: false,
        preserveNewlines: true,
        selectors: [
            { selector: 'img', format: 'skip' },
            { selector: 'script', format: 'skip' },
            { selector: 'style', format: 'skip' },
            { selector: 'noscript', format: 'skip' },
            { selector: 'a', options: { ignoreHref: true } },
            { selector: 'h1', format: 'inline' },
            { selector: 'h2', format: 'inline' },
            { selector: 'h3', format: 'inline' },
            { selector: 'h4', format: 'inline' },
            { selector: 'h5', format: 'inline' },
            { selector: 'h6', format: 'inline' },
        ],
    });

    return text.replace(/\s+/g, ' ').trim();
}
