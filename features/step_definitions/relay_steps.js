import { Then } from '@cucumber/cucumber';

import assert from 'node:assert';

import { waitForRequest } from '../support/request.js';
import { RELAY_INBOX_PATH } from '../support/wiremock.js';

Then(
    'a {string} activity for {string} is sent to the relay',
    async function (activityType, objectName) {
        const object = this.objects[objectName];

        const request = await waitForRequest(
            'POST',
            RELAY_INBOX_PATH,
            (call) => {
                const json = JSON.parse(call.request.body);

                return (
                    json.type === activityType &&
                    (json.object?.id ?? json.object) === object.id
                );
            },
            {
                retryCount: 0,
                delay: 500,
            },
        );

        assert(request, `${activityType} for "${objectName}" was not sent`);
    },
);
