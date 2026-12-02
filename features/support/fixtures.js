import fs from 'node:fs';
import { resolve } from 'node:path';

import { v4 as uuidv4 } from 'uuid';

import { getCurrentDirectory } from './path.js';
import { getExternalWiremock } from './wiremock.js';

function generateObject(type, content, tags = [], inReplyTo = null) {
    if (type === 'Article') {
        const uuid = uuidv4();
        return {
            '@context': [
                'https://www.w3.org/ns/activitystreams',
                'https://w3id.org/security/data-integrity/v1',
            ],
            type: 'Article',
            id: `https://fake-external-activitypub.test/article/${uuid}`,
            url: `https://fake-external-activitypub.test/article/${uuid}`,
            to: 'as:Public',
            cc: 'https://fake-external-activitypub.test/followers',
            content: content ?? '<p>This is a test article</p>',
            published: new Date(),
            attributedTo: 'https://fake-external-activitypub.test/user',
            tag: tags,
            inReplyTo,
        };
    }

    if (type === 'Note') {
        const uuid = uuidv4();
        return {
            '@context': [
                'https://www.w3.org/ns/activitystreams',
                'https://w3id.org/security/data-integrity/v1',
            ],
            type: 'Note',
            id: `https://fake-external-activitypub.test/note/${uuid}`,
            url: `https://fake-external-activitypub.test/note/${uuid}`,
            to: 'as:Public',
            cc: 'https://fake-external-activitypub.test/followers',
            content: content ?? '<p>This is a test note</p>',
            published: new Date(),
            attributedTo: 'https://fake-external-activitypub.test/user',
            tag: tags,
            inReplyTo,
        };
    }

    if (type === 'Accept') {
        const uuid = uuidv4();
        return {
            '@context': [
                'https://www.w3.org/ns/activitystreams',
                'https://w3id.org/security/data-integrity/v1',
            ],
            type: 'Accept',
            id: `https://fake-external-activitypub.test/accept/${uuid}`,
            url: `https://fake-external-activitypub.test/accept/${uuid}`,
        };
    }
}

export async function createObject(
    type,
    actor,
    content,
    tags = [],
    inReplyTo = null,
    extraProps = {},
) {
    if (typeof content === 'object') {
        return createObject(
            type,
            actor,
            content.content,
            content.tags,
            content.inReplyTo,
            content.extraProps,
        );
    }
    const object = generateObject(type, content, tags, inReplyTo);

    if (!object) {
        throw new Error(`Cannot create objects of type ${type}`);
    }

    object.attributedTo = actor.id;

    Object.assign(object, extraProps);

    const url = new URL(object.id);

    await getExternalWiremock().register(
        {
            method: 'GET',
            endpoint: url.pathname,
        },
        {
            status: 200,
            body: object,
            headers: {
                'Content-Type': 'application/activity+json',
            },
        },
    );

    return object;
}

export async function createActivity(type, object, actor, extras = {}) {
    let activity;

    if (type === 'Follow') {
        activity = {
            '@context': [
                'https://www.w3.org/ns/activitystreams',
                'https://w3id.org/security/data-integrity/v1',
            ],
            type: 'Follow',
            id: `${process.env.URL_EXTERNAL_ACTIVITY_PUB}/follow/${uuidv4()}`,
            to: 'as:Public',
            object: object,
            actor: actor,
        };
    }

    if (type === 'Accept') {
        activity = {
            '@context': [
                'https://www.w3.org/ns/activitystreams',
                'https://w3id.org/security/data-integrity/v1',
            ],
            type: 'Accept',
            id: `${process.env.URL_EXTERNAL_ACTIVITY_PUB}/accept/${uuidv4()}`,
            to: 'as:Public',
            object: object,
            actor: actor,
        };
    }

    if (type === 'Reject') {
        activity = {
            '@context': [
                'https://www.w3.org/ns/activitystreams',
                'https://w3id.org/security/data-integrity/v1',
            ],
            type: 'Reject',
            id: `${process.env.URL_EXTERNAL_ACTIVITY_PUB}/reject/${uuidv4()}`,
            to: 'as:Public',
            object: object,
            actor: actor,
        };
    }

    if (type === 'Create') {
        activity = {
            '@context': [
                'https://www.w3.org/ns/activitystreams',
                'https://w3id.org/security/data-integrity/v1',
            ],
            type: 'Create',
            id: `${process.env.URL_EXTERNAL_ACTIVITY_PUB}/create/${uuidv4()}`,
            to: 'as:Public',
            object: object,
            actor: actor,
        };
    }

    if (type === 'Announce') {
        activity = {
            '@context': [
                'https://www.w3.org/ns/activitystreams',
                'https://w3id.org/security/data-integrity/v1',
            ],
            type: 'Announce',
            id: `${process.env.URL_EXTERNAL_ACTIVITY_PUB}/announce/${uuidv4()}`,
            to: 'as:Public',
            object: object,
            actor: actor,
        };
    }

    if (type === 'Like') {
        activity = {
            '@context': [
                'https://www.w3.org/ns/activitystreams',
                'https://w3id.org/security/data-integrity/v1',
            ],
            type: 'Like',
            id: `${process.env.URL_EXTERNAL_ACTIVITY_PUB}/like/${uuidv4()}`,
            to: 'as:Public',
            object: object,
            actor: actor,
        };
    }

    if (type === 'Undo') {
        activity = {
            '@context': [
                'https://www.w3.org/ns/activitystreams',
                'https://w3id.org/security/data-integrity/v1',
            ],
            type: 'Undo',
            id: `${process.env.URL_EXTERNAL_ACTIVITY_PUB}/undo/${uuidv4()}`,
            to: 'as:Public',
            object: object,
            actor: actor,
        };
    }

    if (type === 'Delete') {
        activity = {
            '@context': [
                'https://www.w3.org/ns/activitystreams',
                'https://w3id.org/security/data-integrity/v1',
            ],
            type: 'Delete',
            id: `${process.env.URL_EXTERNAL_ACTIVITY_PUB}/delete/${uuidv4()}`,
            to: 'as:Public',
            object: object,
            actor: actor,
        };
    }

    if (type === 'Update') {
        activity = {
            '@context': [
                'https://www.w3.org/ns/activitystreams',
                'https://w3id.org/security/data-integrity/v1',
            ],
            type: 'Update',
            id: `${process.env.URL_EXTERNAL_ACTIVITY_PUB}/update/${uuidv4()}`,
            to: 'as:Public',
            object: object,
            actor: actor,
        };
    }

    if (type === 'Move') {
        activity = {
            '@context': [
                'https://www.w3.org/ns/activitystreams',
                'https://w3id.org/security/data-integrity/v1',
            ],
            type: 'Move',
            id: `${process.env.URL_EXTERNAL_ACTIVITY_PUB}/move/${uuidv4()}`,
            to: 'as:Public',
            object: object,
            target: extras.target,
            actor: actor,
        };
    }

    const externalActivityPub = getExternalWiremock();

    await externalActivityPub.register(
        {
            method: 'GET',
            endpoint: activity.id.replace(
                process.env.URL_EXTERNAL_ACTIVITY_PUB,
                '',
            ),
        },
        {
            status: 200,
            body: activity,
            headers: {
                'Content-Type': 'application/activity+json',
            },
        },
    );

    return activity;
}

export async function createActor(
    name,
    { remote = true, type = 'Person', aliases, ghostShaped = false } = {},
) {
    if (remote === false) {
        return {
            '@context': [
                'https://www.w3.org/ns/activitystreams',
                'https://w3id.org/security/data-integrity/v1',
            ],
            id: 'https://self.test/.ghost/activitypub/users/index',
            url: 'https://self.test/.ghost/activitypub/users/index',
            type,

            handle: '@index@self.test',

            preferredUsername: 'index',
            name,
            summary: 'A test actor for testing',

            inbox: 'https://self.test/.ghost/activitypub/inbox/index',
            outbox: 'https://self.test/.ghost/activitypub/outbox/index',
            followers: 'https://self.test/.ghost/activitypub/followers/index',
            following: 'https://self.test/.ghost/activitypub/following/index',
            liked: 'https://self.test/.ghost/activitypub/liked/index',

            'https://w3id.org/security#publicKey': {
                id: 'https://self.test/.ghost/activitypub/users/index#main-key',
                type: 'https://w3id.org/security#Key',
                'https://w3id.org/security#owner': {
                    id: 'https://self.test/.ghost/activitypub/users/index',
                },
                'https://w3id.org/security#publicKeyPem':
                    '-----BEGIN PUBLIC KEY-----\nMIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAtSc3IqGjRaO3vcFdQ15D\nF90WVJC6tb2QwYBh9kQYVlQ1VhBiF6E4GK2okvyvukIL5PHLCgfQrfJmSiopk9Xo\n46Qri6rJbcPoWoZz/jWN0pfmU20hNuTQx6ebSoSkg6rHv1MKuy5LmDGLFC2ze3kU\nsY8u7X6TOBrifs/N+goLaH3+SkT2hZDKWJrmDyHzj043KLvXs/eiyu50M+ERoSlg\n70uO7QAXQFuLMILdy0UNJFM4xjlK6q4Jfbm4MC8QRG+i31AkmNvpY9JqCLqu0mGD\nBrdfJeN8PN+7DHW/Pzspf5RlJtlvBx1dS8Bxo2xteUyLGIaTZ9HZFhHc3IrmmKeW\naQIDAQAB\n-----END PUBLIC KEY-----\n',
            },
        };
    }

    const host = 'https://fake-external-activitypub.test';
    const actorPath = ghostShaped
        ? `/.ghost/activitypub/users/${name}`
        : `/user/${name}`;
    const inboxPath = ghostShaped
        ? `/.ghost/activitypub/inbox/${name}`
        : `/inbox/${name}`;
    const followersPath = ghostShaped
        ? `/.ghost/activitypub/followers/${name}`
        : `/followers/${name}`;
    const followingPath = ghostShaped
        ? `/.ghost/activitypub/following/${name}`
        : `/following/${name}`;
    const likedPath = ghostShaped
        ? `/.ghost/activitypub/liked/${name}`
        : `/liked/${name}`;

    const user = {
        '@context': [
            'https://www.w3.org/ns/activitystreams',
            'https://w3id.org/security/data-integrity/v1',
        ],
        id: `${host}${actorPath}`,
        url: `${host}${actorPath}`,
        type,

        handle: `@${name}@fake-external-activitypub.test`,

        preferredUsername: name,
        name,
        summary: 'A test actor for testing',

        inbox: `${host}${inboxPath}`,
        outbox: `${host}${inboxPath}`,
        followers: `${host}${followersPath}`,
        following: `${host}${followingPath}`,
        liked: `${host}${likedPath}`,

        'https://w3id.org/security#publicKey': {
            id: `${host}${actorPath}#main-key`,
            type: 'https://w3id.org/security#Key',
            'https://w3id.org/security#owner': {
                id: `${host}${actorPath}`,
            },
            'https://w3id.org/security#publicKeyPem':
                '-----BEGIN PUBLIC KEY-----\nMIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAtSc3IqGjRaO3vcFdQ15D\nF90WVJC6tb2QwYBh9kQYVlQ1VhBiF6E4GK2okvyvukIL5PHLCgfQrfJmSiopk9Xo\n46Qri6rJbcPoWoZz/jWN0pfmU20hNuTQx6ebSoSkg6rHv1MKuy5LmDGLFC2ze3kU\nsY8u7X6TOBrifs/N+goLaH3+SkT2hZDKWJrmDyHzj043KLvXs/eiyu50M+ERoSlg\n70uO7QAXQFuLMILdy0UNJFM4xjlK6q4Jfbm4MC8QRG+i31AkmNvpY9JqCLqu0mGD\nBrdfJeN8PN+7DHW/Pzspf5RlJtlvBx1dS8Bxo2xteUyLGIaTZ9HZFhHc3IrmmKeW\naQIDAQAB\n-----END PUBLIC KEY-----\n',
        },
    };

    if (aliases) {
        user.alsoKnownAs = aliases.map((alias) => alias?.id ?? alias);
    }

    const externalActivityPub = getExternalWiremock();

    await Promise.all([
        externalActivityPub.register(
            {
                method: 'POST',
                endpoint: inboxPath,
            },
            {
                status: 202,
            },
        ),
        externalActivityPub.register(
            {
                method: 'GET',
                endpoint: actorPath,
            },
            {
                status: 200,
                body: user,
                headers: {
                    'Content-Type': 'application/activity+json',
                },
            },
        ),
        externalActivityPub.register(
            {
                method: 'GET',
                endpoint: followersPath,
            },
            {
                status: 200,
                body: {
                    '@context': 'https://www.w3.org/ns/activitystreams',
                    type: 'OrderedCollection',
                    totalItems: 0,
                    orderedItems: [],
                },
                headers: {
                    'Content-Type': 'application/activity+json',
                },
            },
        ),
        externalActivityPub.register(
            {
                method: 'GET',
                endpoint: followingPath,
            },
            {
                status: 200,
                body: {
                    '@context': 'https://www.w3.org/ns/activitystreams',
                    type: 'OrderedCollection',
                    totalItems: 0,
                    orderedItems: [],
                },
                headers: {
                    'Content-Type': 'application/activity+json',
                },
            },
        ),
        externalActivityPub.register(
            {
                method: 'GET',
                endpoint: `/.well-known/webfinger?resource=${encodeURIComponent(`acct:${name}@fake-external-activitypub.test`)}`,
            },
            {
                status: 200,
                body: {
                    subject: `acct:${name}@fake-external-activitypub.test`,
                    aliases: [`${host}${actorPath}`],
                    links: [
                        {
                            rel: 'self',
                            href: `${host}${actorPath}`,
                            type: 'application/activity+json',
                        },
                        {
                            rel: 'http://webfinger.net/rel/profile-page',
                            href: 'https://activitypub.ghost.org/',
                        },
                        {
                            rel: 'http://webfinger.net/rel/avatar',
                            href: 'https://activitypub.ghost.org/content/images/2024/09/ghost-orb-white-squircle-07.png',
                        },
                    ],
                },
            },
        ),
    ]);

    return user;
}

export function createWebhookPost() {
    const uuid = uuidv4();

    return {
        post: {
            current: {
                uuid,
                title: 'Test Post',
                html: '<p>This is a test post</p>',
                excerpt: 'This is a test post',
                custom_excerpt: null,
                feature_image: null,
                published_at: new Date().toISOString(),
                url: `https://fake-external-activitypub.test/post/${uuid}`,
                visibility: 'public',
                authors: [
                    {
                        name: 'Testing',
                        profile_image: '//gravatar.com/avatar/blah',
                    },
                ],
            },
        },
    };
}

let webhookSecret;

export function getWebhookSecret() {
    if (!webhookSecret) {
        webhookSecret = fs.readFileSync(
            resolve(getCurrentDirectory(), '../fixtures/webhook_secret.txt'),
            'utf8',
        );
    }

    return webhookSecret;
}
