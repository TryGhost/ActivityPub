import { Then, When } from '@cucumber/cucumber';

import assert from 'node:assert';

import { v4 as uuidv4 } from 'uuid';

import { createObject } from '../support/fixtures.js';
import { fetchActivityPub, waitForRequest } from '../support/request.js';

const QUOTE_CONTEXT = [
    'https://www.w3.org/ns/activitystreams',
    {
        QuoteRequest: 'https://w3id.org/fep/044f#QuoteRequest',
        quote: { '@id': 'https://w3id.org/fep/044f#quote', '@type': '@id' },
    },
];

const PUBLIC = [
    'as:Public',
    'Public',
    'https://www.w3.org/ns/activitystreams#Public',
];

async function fetchJson(url) {
    const response = await fetchActivityPub(url, {
        headers: { Accept: 'application/activity+json' },
    });
    assert.equal(
        response.status,
        200,
        `GET ${url} returned ${response.status}`,
    );
    return response.json();
}

Then(
    'the object {string} allows anyone to quote it',
    async function (objectName) {
        const object = this.objects[objectName];
        if (!object) {
            throw new Error(`Object ${objectName} not found`);
        }

        const json = await fetchJson(object.id);

        assert.ok(
            PUBLIC.includes(
                json.interactionPolicy?.canQuote?.automaticApproval,
            ),
            `Unexpected canQuote: ${JSON.stringify(json.interactionPolicy)}`,
        );
    },
);

When('{string} asks to quote {string}', async function (actorName, objectName) {
    const actor = this.actors[actorName];
    if (!actor) {
        throw new Error(
            `Actor ${actorName} not found - did you forget a step?`,
        );
    }
    const target = this.objects[objectName];
    if (!target) {
        throw new Error(`Object ${objectName} not found`);
    }

    const quote = await createObject('Note', actor, {
        content: 'Look at this',
        extraProps: {
            '@context': QUOTE_CONTEXT,
            quote: target.id,
        },
    });

    const quoteRequest = {
        '@context': QUOTE_CONTEXT,
        type: 'QuoteRequest',
        id: `${process.env.URL_EXTERNAL_ACTIVITY_PUB}/quote-request/${uuidv4()}`,
        actor: actor.id,
        object: target.id,
        instrument: quote,
    };

    const response = await fetchActivityPub(
        'https://self.test/.ghost/activitypub/inbox/index',
        {
            method: 'POST',
            headers: { 'Content-Type': 'application/ld+json' },
            body: JSON.stringify(quoteRequest),
        },
    );
    assert.equal(response.status, 202);

    this.quote = quote;
    this.quoteTarget = target;
    this.quoteRequest = quoteRequest;
});

Then(
    '{string} receives an Accept for the quote request',
    async function (actorName) {
        const actor = this.actors[actorName];
        const requestId = this.quoteRequest.id;

        const call = await waitForRequest(
            'POST',
            new URL(actor.inbox).pathname,
            (call) => {
                const body = JSON.parse(call.request.body);
                return (
                    body.type === 'Accept' &&
                    (body.object?.id ?? body.object) === requestId
                );
            },
        );

        this.quoteAccept = JSON.parse(call.request.body);
    },
);

Then(
    'the quote authorization approves the quote of {string}',
    async function (objectName) {
        const target = this.objects[objectName];
        const authorizationId =
            this.quoteAccept.result?.id ?? this.quoteAccept.result;
        assert.ok(authorizationId, 'Accept has no result');

        const authorization = await fetchJson(authorizationId);

        assert.equal(authorization.type, 'QuoteAuthorization');
        assert.equal(authorization.interactingObject, this.quote.id);
        assert.equal(authorization.interactionTarget, target.id);
    },
);
