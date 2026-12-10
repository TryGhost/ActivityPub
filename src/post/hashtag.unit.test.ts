import { describe, expect, it } from 'vitest';

import {
    getHashtagPageDomain,
    getHashtagPageUrl,
    getHashtagServiceHandle,
    normalizeHashtag,
    normalizeHashtags,
    TAGS_PUB_DOMAIN,
} from '@/post/hashtag';

describe('normalizeHashtag', () => {
    it('should strip the leading # and lowercase the name', () => {
        expect(normalizeHashtag('#GhostCMS')).toBe('ghostcms');
        expect(normalizeHashtag('GhostCMS')).toBe('ghostcms');
    });

    it('should apply unicode normalization', () => {
        // Decomposed "é" and fullwidth letters
        expect(normalizeHashtag('#cafe\u0301')).toBe('café');
        expect(normalizeHashtag('#ＧＨＯＳＴ')).toBe('ghost');
    });

    it('should accept letters, numbers and underscores', () => {
        expect(normalizeHashtag('#web_3')).toBe('web_3');
        expect(normalizeHashtag('#日本語')).toBe('日本語');
    });

    it('should reject names that are not valid hashtags', () => {
        expect(normalizeHashtag('')).toBeNull();
        expect(normalizeHashtag('#')).toBeNull();
        expect(normalizeHashtag('#2024')).toBeNull();
        expect(normalizeHashtag('#_')).toBeNull();
        expect(normalizeHashtag('#two words')).toBeNull();
        expect(normalizeHashtag('#with-dash')).toBeNull();
        expect(normalizeHashtag(`#${'a'.repeat(101)}`)).toBeNull();
    });

    it('should accept names up to 100 characters', () => {
        expect(normalizeHashtag(`#${'a'.repeat(100)}`)).toBe('a'.repeat(100));
    });
});

describe('normalizeHashtags', () => {
    it('should normalize, deduplicate and drop invalid names', () => {
        expect(
            normalizeHashtags(['#Ghost', 'ghost', '#GHOST', '#2024', '#News']),
        ).toEqual(['ghost', 'news']);
    });
});

describe('getHashtagPageDomain', () => {
    it('should default to tags.pub when the variable is not set', () => {
        expect(getHashtagPageDomain(undefined)).toBe('tags.pub');
    });

    it('should return no domain when the variable is empty', () => {
        expect(getHashtagPageDomain('')).toBeNull();
        expect(getHashtagPageDomain('  ')).toBeNull();
    });

    it('should return a custom domain', () => {
        expect(getHashtagPageDomain('tags.example.com')).toBe(
            'tags.example.com',
        );
    });
});

describe('getHashtagPageUrl', () => {
    it('should return the page for the hashtag on the domain', () => {
        expect(getHashtagPageUrl('coffee', TAGS_PUB_DOMAIN)?.href).toBe(
            'https://tags.pub/profile/coffee',
        );
        expect(getHashtagPageUrl('coffee', 'tags.example.com')?.href).toBe(
            'https://tags.example.com/profile/coffee',
        );
    });

    it('should fold the name the way tags.pub does', () => {
        expect(getHashtagPageUrl('Café_Culture', TAGS_PUB_DOMAIN)?.href).toBe(
            'https://tags.pub/profile/cafeculture',
        );
        expect(getHashtagPageUrl('ＧＨＯＳＴ', TAGS_PUB_DOMAIN)?.href).toBe(
            'https://tags.pub/profile/ghost',
        );
        expect(getHashtagPageUrl('Кофе', TAGS_PUB_DOMAIN)?.href).toBe(
            'https://tags.pub/profile/kofe',
        );
    });

    it('should return null if nothing is left after folding', () => {
        expect(getHashtagPageUrl('_', TAGS_PUB_DOMAIN)).toBeNull();
    });

    it('should return null without a domain', () => {
        expect(getHashtagPageUrl('coffee', null)).toBeNull();
    });
});

describe('getHashtagServiceHandle', () => {
    it('should return the handle of the hashtag account on the service', () => {
        expect(getHashtagServiceHandle('ghost', 'tags.pub')).toBe(
            '@ghost@tags.pub',
        );
        expect(getHashtagServiceHandle('web3', 'tags.pub')).toBe(
            '@web3@tags.pub',
        );
    });

    it('should return null for hashtags the service would fold into another', () => {
        expect(getHashtagServiceHandle('café', 'tags.pub')).toBeNull();
        expect(getHashtagServiceHandle('open_web', 'tags.pub')).toBeNull();
    });
});
