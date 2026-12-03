import { Given, Then, When } from '@cucumber/cucumber';

import assert from 'node:assert';

import { v4 as uuidv4 } from 'uuid';

import { waitForAPObjectInFeed } from '../support/feed.js';
import { createActivity, createObject } from '../support/fixtures.js';
import { waitForItemInNotifications } from '../support/notifications.js';
import { fetchActivityPub, waitForRequest } from '../support/request.js';
import { getExternalWiremock } from '../support/wiremock.js';

const QUOTE_CONTEXT = [
    'https://www.w3.org/ns/activitystreams',
    {
        gts: 'https://gotosocial.org/ns#',
        QuoteRequest: 'https://w3id.org/fep/044f#QuoteRequest',
        QuoteAuthorization: 'https://w3id.org/fep/044f#QuoteAuthorization',
        quote: { '@id': 'https://w3id.org/fep/044f#quote', '@type': '@id' },
        quoteAuthorization: {
            '@id': 'https://w3id.org/fep/044f#quoteAuthorization',
            '@type': '@id',
        },
        interactingObject: { '@id': 'gts:interactingObject', '@type': '@id' },
        interactionTarget: { '@id': 'gts:interactionTarget', '@type': '@id' },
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

When('{string} publishes the approved quote', async function (actorName) {
    const actor = this.actors[actorName];
    const quoteAuthorization =
        this.quoteAccept.result?.id ?? this.quoteAccept.result;
    const quote = await republishObject({ ...this.quote, quoteAuthorization });
    const activity = await createActivity('Create', quote, actor);

    const response = await fetchActivityPub(
        'https://self.test/.ghost/activitypub/inbox/index',
        {
            method: 'POST',
            headers: { 'Content-Type': 'application/ld+json' },
            body: JSON.stringify(activity),
        },
    );
    assert.equal(response.status, 202);

    this.quote = quote;
});

Then('the quote is in our notifications', async function () {
    const found = await waitForItemInNotifications(
        (notification) =>
            notification.type === 'quote' &&
            notification.post?.id === this.quote.id,
    );
    assert(found, `Expected quote ${this.quote.id} to be in notifications`);
});

Given('{string} has a note {string}', async function (actorName, noteName) {
    const actor = this.actors[actorName];
    if (!actor) {
        throw new Error(
            `Actor ${actorName} not found - did you forget a step?`,
        );
    }

    this.objects[noteName] = await createObject('Note', actor, {
        content: 'Quote me',
    });
});

// The quoted author's server publishes the authorization
async function publishQuoteAuthorization(quote, target) {
    const authorizationId = `${process.env.URL_EXTERNAL_ACTIVITY_PUB}/quote-authorization/${uuidv4()}`;

    await getExternalWiremock().register(
        {
            method: 'GET',
            endpoint: new URL(authorizationId).pathname,
        },
        {
            status: 200,
            body: {
                '@context': QUOTE_CONTEXT,
                type: 'QuoteAuthorization',
                id: authorizationId,
                attributedTo: target.attributedTo,
                interactingObject: quote.id,
                interactionTarget: target.id,
            },
            headers: {
                'Content-Type': 'application/activity+json',
            },
        },
    );

    return authorizationId;
}

async function createQuote(actorName, targetName, quoteName, approved) {
    const actor = this.actors[actorName];
    if (!actor) {
        throw new Error(
            `Actor ${actorName} not found - did you forget a step?`,
        );
    }
    const target = this.objects[targetName];
    if (!target) {
        throw new Error(`Object ${targetName} not found`);
    }

    let quote = await createObject('Note', actor, {
        content: '<p>Look at this</p>',
        extraProps: {
            '@context': QUOTE_CONTEXT,
            quote: target.id,
        },
    });

    if (approved) {
        const quoteAuthorization = await publishQuoteAuthorization(
            quote,
            target,
        );
        quote = await republishObject({ ...quote, quoteAuthorization });
    }

    this.objects[quoteName] = quote;
    this.activities[quoteName] = await createActivity('Create', quote, actor);
}

async function republishObject(object) {
    await getExternalWiremock().register(
        {
            method: 'GET',
            endpoint: new URL(object.id).pathname,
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

Given(
    '{string} quotes {string} in {string} with approval',
    async function (actorName, targetName, quoteName) {
        await createQuote.call(this, actorName, targetName, quoteName, true);
    },
);

Given(
    '{string} quotes {string} in {string} without approval',
    async function (actorName, targetName, quoteName) {
        await createQuote.call(this, actorName, targetName, quoteName, false);
    },
);

// Mastodon sends the Create while the quote is pending and an Update with
// the quoteAuthorization once the quoted author approves it
Given(
    '{string} updates {string} after {string} approves the quote as {string}',
    async function (actorName, quoteName, targetName, activityName) {
        const actor = this.actors[actorName];
        const quote = this.objects[quoteName];
        const target = this.objects[targetName];
        if (!actor || !quote || !target) {
            throw new Error(
                `${actorName}, ${quoteName} or ${targetName} not found - did you forget a step?`,
            );
        }

        const quoteAuthorization = await publishQuoteAuthorization(
            quote,
            target,
        );
        const approved = await republishObject({
            ...quote,
            quoteAuthorization,
        });

        this.objects[quoteName] = approved;
        this.activities[activityName] = await createActivity(
            'Update',
            approved,
            actor,
        );
    },
);

async function waitForQuoteInFeed(noteId, retries = 5, delay = 0) {
    const found = await waitForAPObjectInFeed(noteId);
    if (found.quote || retries === 0) {
        return found;
    }

    await new Promise((resolve) => setTimeout(resolve, delay));
    return waitForQuoteInFeed(noteId, retries - 1, delay + 500);
}

Then(
    'the note {string} in our feed quotes {string}',
    async function (noteName, targetName) {
        const note = this.objects[noteName];
        const target = this.objects[targetName];

        const found = await waitForQuoteInFeed(note.id);

        assert.equal(found.quote?.id, target.id);
        assert.equal(found.quote.content, target.content);
    },
);

Then('the note {string} in our feed has no quote', async function (noteName) {
    const note = this.objects[noteName];

    const found = await waitForAPObjectInFeed(note.id);

    assert.equal(found.quote, null);
});

Given(
    '{string} has a note {string} that anyone can quote',
    async function (actorName, noteName) {
        const actor = this.actors[actorName];
        if (!actor) {
            throw new Error(
                `Actor ${actorName} not found - did you forget a step?`,
            );
        }

        this.objects[noteName] = await createObject('Note', actor, {
            content: 'Quote me',
            extraProps: {
                '@context': [
                    'https://www.w3.org/ns/activitystreams',
                    'https://gotosocial.org/ns',
                ],
                interactionPolicy: {
                    canQuote: {
                        automaticApproval:
                            'https://www.w3.org/ns/activitystreams#Public',
                    },
                },
            },
        });
    },
);

When(
    'we quote {string} in {string} with the content',
    async function (targetName, quoteName, content) {
        const target = this.objects[targetName];
        if (!target) {
            throw new Error(`Object ${targetName} not found`);
        }

        this.response = await fetchActivityPub(
            `https://self.test/.ghost/activitypub/v1/actions/quote/${encodeURIComponent(target.id)}`,
            {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ content }),
            },
        );

        if (this.response.ok) {
            const { post } = await this.response.clone().json();
            this.objects[quoteName] = post;
        }
    },
);

Then(
    'our quote {string} is waiting for {string}',
    async function (quoteName, targetName) {
        const quote = this.objects[quoteName];
        const target = this.objects[targetName];

        assert.equal(quote.quote?.id, target.id);
        assert.match(quote.content, /class="quote-inline"/);
    },
);

Then(
    '{string} receives a QuoteRequest for {string}',
    async function (actorName, quoteName) {
        const actor = this.actors[actorName];
        const quote = this.objects[quoteName];

        const call = await waitForRequest(
            'POST',
            new URL(actor.inbox).pathname,
            (call) => {
                const body = JSON.parse(call.request.body);
                return (
                    body.type === 'QuoteRequest' &&
                    (body.instrument?.id ?? body.instrument) === quote.id
                );
            },
        );

        this.ourQuoteRequest = JSON.parse(call.request.body);

        // Other servers fetch the request to check it is ours
        const request = await fetchJson(this.ourQuoteRequest.id);
        assert.equal(request.type, 'QuoteRequest');
    },
);

async function answerQuoteRequest(actorName, type, extra = {}) {
    const actor = this.actors[actorName];

    const response = await fetchActivityPub(
        'https://self.test/.ghost/activitypub/inbox/index',
        {
            method: 'POST',
            headers: { 'Content-Type': 'application/ld+json' },
            body: JSON.stringify({
                '@context': QUOTE_CONTEXT,
                type,
                id: `${process.env.URL_EXTERNAL_ACTIVITY_PUB}/${type.toLowerCase()}/${uuidv4()}`,
                actor: actor.id,
                object: this.ourQuoteRequest.id,
                ...extra,
            }),
        },
    );
    assert.equal(response.status, 202);
}

When(
    '{string} accepts the quote of {string}',
    async function (actorName, targetName) {
        const target = this.objects[targetName];
        const quote = { id: this.ourQuoteRequest.instrument.id };

        this.ourQuoteAuthorization = await publishQuoteAuthorization(
            quote,
            target,
        );

        await answerQuoteRequest.call(this, actorName, 'Accept', {
            result: this.ourQuoteAuthorization,
        });
    },
);

When('{string} rejects the quote', async function (actorName) {
    await answerQuoteRequest.call(this, actorName, 'Reject');
});

function waitForQuoteUpdate(actor, quote, matches) {
    return waitForRequest('POST', new URL(actor.inbox).pathname, (call) => {
        const body = JSON.parse(call.request.body);
        return (
            body.type === 'Update' &&
            body.object?.id === quote.id &&
            matches(body.object)
        );
    });
}

Then(
    '{string} receives an Update approving {string}',
    async function (actorName, quoteName) {
        const found = await waitForQuoteUpdate(
            this.actors[actorName],
            this.objects[quoteName],
            (object) =>
                object.quoteAuthorization === this.ourQuoteAuthorization,
        );

        assert.ok(found, 'No Update with the quote authorization was sent');
    },
);

Then(
    '{string} receives an Update dropping the quote from {string}',
    async function (actorName, quoteName) {
        const found = await waitForQuoteUpdate(
            this.actors[actorName],
            this.objects[quoteName],
            (object) => object.quote === undefined,
        );

        assert.ok(found, 'No Update without the quote was sent');
    },
);
