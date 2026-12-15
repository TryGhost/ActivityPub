# Message Queue Adapters

## Status

Proposed

## Context

With `USE_MQ=true` the service needs Google Cloud Pub/Sub. Without it, Fedify sends activities inside the request, in parallel, with no retry, and `commandBus` handles events in-process. A self-hosted install that wants a real queue has no option besides GCP.

Pub/Sub carries two channels:

- Fedify's `MessageQueue`, for federation tasks (`GCloudPubSubPushMessageQueue`)
- the events channel behind `commandBus` (`PubSubEvents`), for events such as `PostInteractionCountsUpdateRequestedEvent`

The Pub/Sub queue also enforced rules that have nothing to do with Pub/Sub. It dropped messages to internal accounts and to inboxes in delivery backoff, and it recorded and cleared delivery failures. A second transport would have had to copy that logic.

## Decision

A message queue adapter carries both channels. `MQ_ADAPTER` selects it, by built-in name or by path to a module. The default is `gcloud-pubsub`, so existing deployments need no change.

```typescript
// src/mq/adapter.ts
interface MessageQueueAdapter {
    readonly queue: MessageQueue;
    publishEvent(event: QueuedEvent): Promise<void>;
    listenEvents(handler: QueuedEventHandler): void;
    readonly routes: MessageQueueAdapterRoute[];
}
```

Adapters only move messages. Delivery rules stay in core and apply to every adapter:

- `FederationQueue` wraps the adapter's queue. It drops messages to internal accounts and to inboxes in delivery backoff, and clears an inbox's delivery failures after its message is handled.
- `DeliveryFailures` records permanent failures. Adapters that retry natively call `recordPermanentDeliveryFailure` from their dependencies when they give up on a message. For the other queues, core records the inboxes that Fedify gives up on.
- `QueuedEvents` is the `commandBus`. It serializes events on the way out, deserializes them on the way in, and runs listeners in a Fedify context for the event's host.
- Fedify's circuit breaker stays off for queues with `nativeRetrial: true` and is on otherwise. Holding a host means re-enqueuing with a delay, which only works when the queue supports delays.

Transports that push messages over HTTP return routes, which core registers as POST routes. Pull-based transports return none.

The loader imports built-in adapters statically, so they end up in the esbuild bundle. Only custom adapters, given as a path, use `import()`. The loader checks the adapter's members at boot and fails with the list of what is missing.

## Consequences

### Positive

- A deployment can use a queue other than Pub/Sub without forking
- Every adapter drops messages to internal accounts and to inboxes in backoff, and clears an inbox's failures once delivery succeeds, because core does it
- Pub/Sub-only code (retry topic, push auth, OIDC check) lives in one directory

### Negative

- Two extension points per adapter (queue and events) instead of one
- Custom adapters import types from the service, so changes to `src/mq/adapter.ts` can break them

## Risks

- `FederationQueue` does not implement `enqueueMany`, because Fedify changes how it fans out when the method exists. An adapter that wants batching needs core support first.
- Adapters decide their own retry semantics. An adapter with `nativeRetrial: true` that never calls `recordPermanentDeliveryFailure` leaves inboxes without backoff.
- With `nativeRetrial: false`, core records a failure through Fedify's `setOutboxPermanentFailureHandler`, which Fedify only calls for `404` and `410` responses and when its circuit breaker stops holding an activity. An inbox that keeps failing with other errors does not enter backoff, and the circuit breaker is what holds deliveries to it.
