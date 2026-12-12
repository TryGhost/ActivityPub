# Message Queue Adapters

With `USE_MQ=true`, a message queue adapter carries two channels:

- Fedify's queue, which sends and receives activities
- the events channel behind `commandBus`, which runs event listeners on whichever instance picks the event up

`MQ_ADAPTER` selects the adapter. Built-in adapters:

| Name | Transport |
|------|-----------|
| `gcloud-pubsub` (default) | Google Cloud Pub/Sub push subscriptions, see [env vars](./env-vars.md#gcloud-pubsub-adapter) |
| `redis` | Redis sorted sets, polled by every instance, see [env vars](./env-vars.md#redis-adapter). A message is removed from Redis before it is handled, so an instance that dies mid-message loses it |

## Custom adapters

Set `MQ_ADAPTER` to the path of an ES module, absolute or relative to the working directory (e.g. `./adapters/my-queue.mjs`). Its default export is a factory that returns the adapter, or a promise of it:

```javascript
export default async function createAdapter({
    logger,
    reportError,
    recordPermanentDeliveryFailure,
}) {
    return {
        // A Fedify MessageQueue, see https://fedify.dev/manual/mq
        queue,
        // Publish { name, host, data }. Throw if publishing failed
        async publishEvent(event) {},
        // Call handler(event) for every event. It throws when the event
        // should be retried
        listenEvents(handler) {},
        // [{ path, middleware, handler }] for transports that push messages
        // over HTTP, registered as POST routes. [] for pull-based transports
        routes: [],
    };
}
```

The service checks these members and the shape of each route at boot, and refuses to start if anything is missing or invalid. `src/mq/adapter.ts` has the TypeScript types.

### What the service handles for you

Every adapter's queue gets wrapped, so the adapter does not need to:

- drop messages to internal accounts or to inboxes in delivery backoff
- clear an inbox's delivery failures after its message was handled
- deserialize events or set up the Fedify context for the event's host

### What the adapter handles

- Retries. With `nativeRetrial: true` on the queue, the transport retries failed messages and Fedify's circuit breaker is off. Call `recordPermanentDeliveryFailure(message, error)` when you give up on a message, so its inbox gets a backoff. Without `nativeRetrial`, Fedify retries, its circuit breaker is on, and the service records the inboxes Fedify gives up on. `enqueue` must then honour the `delay` option.
- Reporting unexpected transport errors through `reportError`.
- Keeping the queue running when a handler throws. Fedify has already retried or given up on the task by then, so report the error and move on to the next message.
