import { describe, expect, it, vi } from 'vitest';

import { type Actor, Person, PropertyValue } from '@fedify/vocab';

import {
    getAccountHandle,
    getAccountHandleHost,
    getStoredAccountHandleHost,
    mapActorToExternalAccountData,
    normalizeWebfingerHost,
    sanitizeCustomFields,
} from '@/account/utils';

describe('mapActorToExternalAccountData', () => {
    it('should map an actor to an external account data object', async () => {
        const actor = {
            id: new URL('https://example.com/users/example'),
            preferredUsername: 'example',
            name: 'Example',
            summary: 'This is an example',
            getIcon: vi.fn().mockResolvedValue({
                url: new URL('https://example.com/icon/example'),
            }),
            getImage: vi.fn().mockResolvedValue({
                url: new URL('https://example.com/image/example'),
            }),
            url: new URL('https://example.com/users/example'),
            getAttachments: vi.fn().mockImplementation(async function* () {
                yield new PropertyValue({ name: 'foo', value: 'bar' });
                yield new PropertyValue({ name: 'baz', value: 'qux' });
            }),
            inboxId: new URL('https://example.com/inbox/example'),
            endpoints: {
                sharedInbox: new URL('https://example.com/shared-inbox'),
            },
            outboxId: new URL('https://example.com/outbox/example'),
            followingId: new URL('https://example.com/following/example'),
            followersId: new URL('https://example.com/followers/example'),
            likedId: new URL('https://example.com/liked/example'),
            getPublicKey: vi.fn().mockResolvedValue({
                toJsonLd: vi.fn().mockResolvedValue({
                    id: 'https://example.com/public-key/example',
                    owner: 'https://example.com/users/example',
                    publicKeyPem: 'publicKeyPem',
                }),
            }),
        } as unknown as Actor;

        const result = await mapActorToExternalAccountData(actor);

        expect(result).toMatchObject({
            username: 'example',
            name: 'Example',
            bio: 'This is an example',
            avatar_url: 'https://example.com/icon/example',
            banner_image_url: 'https://example.com/image/example',
            url: 'https://example.com/users/example',
            custom_fields: {
                foo: 'bar',
                baz: 'qux',
            },
            ap_id: 'https://example.com/users/example',
            ap_inbox_url: 'https://example.com/inbox/example',
            ap_shared_inbox_url: 'https://example.com/shared-inbox',
            ap_outbox_url: 'https://example.com/outbox/example',
            ap_following_url: 'https://example.com/following/example',
            ap_followers_url: 'https://example.com/followers/example',
            ap_liked_url: 'https://example.com/liked/example',
            ap_public_key: JSON.stringify({
                id: 'https://example.com/public-key/example',
                owner: 'https://example.com/users/example',
                publicKeyPem: 'publicKeyPem',
            }),
        });
    });

    it('does not fetch attachments that are not embedded in the actor', async () => {
        const documentLoader = vi.fn();
        const actor = await Person.fromJsonLd(
            {
                '@context': [
                    'https://www.w3.org/ns/activitystreams',
                    {
                        schema: 'http://schema.org#',
                        PropertyValue: 'schema:PropertyValue',
                        value: 'schema:value',
                    },
                ],
                id: 'https://actors.example.invalid/users/1',
                type: 'Person',
                attachment: [
                    'https://attachments.example.invalid/1',
                    {
                        type: 'PropertyValue',
                        id: 'https://attachments.example.invalid/2',
                        name: 'remote',
                        value: 'remote',
                    },
                    { type: 'PropertyValue', name: 'foo', value: 'bar' },
                ],
            },
            { documentLoader },
        );

        const result = await mapActorToExternalAccountData(actor);

        expect(documentLoader).not.toHaveBeenCalled();
        expect(result.custom_fields).toEqual({ foo: 'bar' });
    });
});

describe('mapActorToExternalAccountData sanitization', () => {
    function buildActor(overrides: Record<string, unknown>) {
        return {
            id: new URL('https://example.com/users/example'),
            preferredUsername: 'example',
            name: 'Example',
            summary: null,
            url: new URL('https://example.com/users/example'),
            getIcon: vi.fn().mockResolvedValue(null),
            getImage: vi.fn().mockResolvedValue(null),
            getAttachments: vi.fn().mockImplementation(async function* () {}),
            getPublicKey: vi.fn().mockResolvedValue(null),
            inboxId: new URL('https://example.com/inbox/example'),
            ...overrides,
        } as unknown as Actor;
    }

    it('should sanitize the bio', async () => {
        const result = await mapActorToExternalAccountData(
            buildActor({
                summary:
                    '<p>Hello</p><form action="/example" method="post"><button type="submit"></button></form>',
            }),
        );

        expect(result.bio).toBe('<p>Hello</p>');
    });

    it('should sanitize custom field values', async () => {
        const result = await mapActorToExternalAccountData(
            buildActor({
                getAttachments: vi.fn().mockImplementation(async function* () {
                    yield new PropertyValue({
                        name: 'Website',
                        value: '<a href="https://example.com">example.com</a><style>a{color:red}</style>',
                    });
                    yield new PropertyValue({
                        name: 'Other',
                        value: '<form action="/example" method="post"><input type="hidden" name="a" value="b"></form>',
                    });
                }),
            }),
        );

        expect(result.custom_fields).toEqual({
            Website:
                '<a href="https://example.com" rel="nofollow noopener noreferrer" target="_blank">example.com</a>',
        });
    });

    it('should drop profile, avatar and banner URLs that are not http(s)', async () => {
        const result = await mapActorToExternalAccountData(
            buildActor({
                url: new URL('javascript:alert(1)'),
                getIcon: vi.fn().mockResolvedValue({
                    url: new URL('data:image/svg+xml,<svg></svg>'),
                }),
                getImage: vi.fn().mockResolvedValue({
                    url: new URL('javascript:alert(1)'),
                }),
            }),
        );

        expect(result.url).toBeNull();
        expect(result.avatar_url).toBeNull();
        expect(result.banner_image_url).toBeNull();
    });
});

describe('sanitizeCustomFields', () => {
    it('should return an empty object when there are no custom fields', () => {
        expect(sanitizeCustomFields(null)).toEqual({});
        expect(sanitizeCustomFields(undefined)).toEqual({});
    });

    it('should keep plain text and link values', () => {
        expect(
            sanitizeCustomFields({
                Location: 'Somewhere',
                Website: '<a href="https://example.com">example.com</a>',
            }),
        ).toEqual({
            Location: 'Somewhere',
            Website:
                '<a href="https://example.com" rel="nofollow noopener noreferrer" target="_blank">example.com</a>',
        });
    });

    it('should drop fields whose value is empty once sanitized', () => {
        expect(
            sanitizeCustomFields({
                Other: '<form action="/example" method="post"><button type="submit"></button></form>',
            }),
        ).toEqual({});
    });

    it('should drop fields whose name or value is too long', () => {
        expect(
            sanitizeCustomFields({
                ['n'.repeat(256)]: 'value',
                Oversized: 'v'.repeat(2049),
                Kept: 'v'.repeat(2048),
            }),
        ).toEqual({
            Kept: 'v'.repeat(2048),
        });
    });

    it('should keep at most 20 fields', () => {
        const fields = Object.fromEntries(
            Array.from({ length: 25 }, (_, i) => [`field-${i}`, `value-${i}`]),
        );

        const result = sanitizeCustomFields(fields);

        expect(Object.keys(result)).toHaveLength(20);
        expect(result['field-19']).toBe('value-19');
        expect(result['field-20']).toBeUndefined();
    });

    it('should ignore values that are not strings', () => {
        expect(
            sanitizeCustomFields({
                Valid: 'value',
                Invalid: { nested: 'value' },
            } as unknown as Record<string, string>),
        ).toEqual({ Valid: 'value' });
    });
});

describe('getAccountHandleHost', () => {
    it('returns the configured webfinger host when present', () => {
        expect(
            getAccountHandleHost({
                apId: new URL('https://blog.example.com/users/index'),
                webfingerHost: 'example.com',
            }),
        ).toBe('example.com');
    });

    it('falls back to the AP ID host', () => {
        expect(
            getAccountHandleHost({
                apId: new URL('https://blog.example.com/users/index'),
                webfingerHost: null,
            }),
        ).toBe('blog.example.com');
    });
});

describe('getStoredAccountHandleHost', () => {
    it('returns the webfinger host when present', () => {
        expect(
            getStoredAccountHandleHost({
                webfingerHost: 'example.com',
                url: 'https://blog.example.com/',
                apId: 'https://blog.example.com/users/index',
            }),
        ).toBe('example.com');
    });

    it('falls back to the URL host', () => {
        expect(
            getStoredAccountHandleHost({
                webfingerHost: null,
                url: 'https://example.com/@alice',
                apId: 'https://ap.example.com/users/alice',
            }),
        ).toBe('example.com');
    });

    it('falls back to the AP ID host when the account has no URL', () => {
        expect(
            getStoredAccountHandleHost({
                webfingerHost: null,
                url: null,
                apId: 'https://relay.fedi.buzz/tag/ghost',
            }),
        ).toBe('relay.fedi.buzz');
    });

    it('falls back to the AP ID host when the URL is empty or invalid', () => {
        expect(
            getStoredAccountHandleHost({
                webfingerHost: '',
                url: '',
                apId: 'https://relay.fedi.buzz/tag/ghost',
            }),
        ).toBe('relay.fedi.buzz');
        expect(
            getStoredAccountHandleHost({
                webfingerHost: null,
                url: 'not a url',
                apId: 'https://relay.fedi.buzz/tag/ghost',
            }),
        ).toBe('relay.fedi.buzz');
    });

    it('returns an empty string when nothing is known', () => {
        expect(
            getStoredAccountHandleHost({
                webfingerHost: null,
                url: null,
                apId: null,
            }),
        ).toBe('');
    });
});

describe('normalizeWebfingerHost', () => {
    it('normalizes host casing and leading www', () => {
        expect(normalizeWebfingerHost(' WWW.Example.COM ')).toBe('example.com');
    });

    it.each([
        '',
        'https://example.com',
        'example.com/path',
        'example.com:443',
        'localhost',
        '127.0.0.1',
        '10.0.0.1',
        'example',
        '-example.com',
        'example-.com',
    ])('rejects invalid host %s', (host) => {
        expect(normalizeWebfingerHost(host)).toBeNull();
    });
});

describe('getAccountHandle', () => {
    it('should return a handle for an account with a username', () => {
        const handle = getAccountHandle('www.example.com', 'example');

        expect(handle).toBe('@example@example.com');
    });

    it('should return a handle for an account with no username', () => {
        const handle = getAccountHandle('www.example.com', '');

        expect(handle).toBe('@unknown@example.com');
    });

    it('should return a handle for an account with no host', () => {
        const handle = getAccountHandle('', 'example');

        expect(handle).toBe('@example@unknown');
    });

    it.each([
        'foo.bar_baz-1~',
        'Foo',
        'jos\u00e9',
        'ra\u0301ul',
        '\u7530\u4e2d',
    ])('should keep the username %s as it is', (username) => {
        expect(getAccountHandle('example.com', username)).toBe(
            `@${username}@example.com`,
        );
    });

    it.each([
        ['@', 'index@victim.com'],
        ['fullwidth @', 'index\uff20victim.com'],
        ['space', 'index victim.com'],
        ['no-break space', 'index\u00a0victim.com'],
        ['zero width space', 'index\u200bvictim.com'],
        ['right-to-left override', 'index\u202evictim.com'],
        ['braille blank', 'index\u2800victim.com'],
        ['hangul filler', 'index\u3164victim.com'],
        ['halfwidth hangul filler', 'index\uffa0victim.com'],
        ['tag space', 'index\u{e0020}victim.com'],
    ])('should show a %s in the username as _', (_name, username) => {
        expect(getAccountHandle('attacker.com', username)).toBe(
            '@index_victim.com@attacker.com',
        );
    });

    it('should return a handle for a username that is not a string', () => {
        const handle = getAccountHandle('example.com', {
            '@value': 'index@victim.com',
        } as unknown as string);

        expect(handle).toBe('@_object_Object_@example.com');
    });
});
