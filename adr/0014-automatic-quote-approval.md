# Approve Quote Requests Automatically

## Status

Proposed

## Context

Mastodon 4.5+ and other servers implement quote posts with
[FEP-044f](https://w3id.org/fep/044f). A server only offers its quote button
when the post publishes an `interactionPolicy.canQuote` rule. Before showing a
quote, the quoting server sends the author a `QuoteRequest` and waits for an
`Accept` that carries a `QuoteAuthorization`. Other servers fetch that
authorization to check the quote is approved, so it has to stay public.

Ghost has no UI for reviewing quote requests or choosing who may quote a post.

## Decision

Every public post (`audience` is `Public`) can be quoted by anyone, including
posts published before quote support. This matches the WordPress ActivityPub
plugin, whose default policy is "Anyone" and applies to existing posts.

- Public posts publish `canQuote: { automaticApproval: Public }`. Other posts
  publish no policy, which servers read as "only the author can quote".
- `QuoteRequestHandler` verifies the request with
  `@fedify/interaction-controls` against the post exactly as we serialize it,
  then evaluates the same policy. We accept when the policy approves
  automatically and the requester is not blocked by the author. We reject
  everything else. There is no manual approval queue.
- Requests that fail verification (the quote doesn't quote our post, or the
  requester didn't write the quote) get no response.
- Each accepted request gets a new `QuoteAuthorization` stored in the key-value
  store and served at `/.ghost/activitypub/quote-authorization/{id}`.

## Consequences

- The policy comes from the post's audience, so no new column is needed.
  Notes and articles stored before this change are served with the policy
  added when they are addressed to Public. Servers that cached an older post
  only see the policy after they fetch it again or receive an `Update`.
- Revoking an approval (a `Delete` of the authorization) and per-post or
  per-site quote settings need a UI and are not implemented.

## References

- [FEP-044f: Consent-respecting quote posts](https://w3id.org/fep/044f)
- [TryGhost/ActivityPub#2379](https://github.com/TryGhost/ActivityPub/issues/2379)
