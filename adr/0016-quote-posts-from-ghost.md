# Quote Posts From Ghost

## Status

Proposed

## Context

ADR-0014 lets other servers quote Ghost posts, and ADR-0015 shows their
approved quotes. Ghost users also want to quote posts. Under FEP-044f the
quoting server publishes the quote, sends the quoted author a `QuoteRequest`,
and waits for an `Accept` that carries a `QuoteAuthorization` or for a
`Reject`. Mastodon 4.5 follows this flow.

Authors state who may quote them in `interactionPolicy.canQuote`. Posts
without a policy may only be quoted by their author.

## Decision

- `POST /.ghost/activitypub/v1/actions/quote/:id` creates a Note that quotes
  the post with that id. The body matches `actions/note`.
- Before creating the quote, `PostService.createQuote` runs
  `quoteInteraction.evaluatePolicy` from `@fedify/interaction-controls` on the
  quoted object. A `denied` result returns 403 with code `quote-not-allowed`.
  This also covers posts with no policy. A `manual` result is allowed, and the
  quote stays pending until the author answers.
- The quote is stored right away. `posts.quote` holds the quoted post, and the
  new `posts.quote_authorization` column stays null until the author approves.
  Remote quotes verified under ADR-0015 store their authorization in the same
  column.
- The Note carries `quote` from the start, and `quoteAuthorization` once it is
  approved. We emit only the FEP-044f properties, without `quoteUrl` or
  `_misskey_quote`, so that servers without consent support do not show a
  pending quote as a quote. Every server sees the
  `<p class="quote-inline">RE: …</p>` link that we prepend to the content.
- After the `Create`, `FediverseBridge` sends a `QuoteRequest` to the quoted
  author's inbox. We store it in the key-value store and serve it at
  `/.ghost/activitypub/quote-request/{id}`, so the answer can be matched to the
  request. We send it to internal authors too, and ADR-0014 answers it there.
- An `Accept` or `Reject` whose object is one of our `QuoteRequest`s goes to
  `QuoteResponseHandler`. It reads the quoting and quoted ids from our stored
  copy of the request, and ignores whatever the response embeds. Only the
  quoted post's author can answer. An `Accept` is applied only after
  `quoteInteraction.verifyAuthorization` checks its `result`.
- On approval we store the authorization. On rejection we clear `posts.quote`
  and keep the fallback link. Either change emits `PostUpdatedEvent`, and the
  bridge sends followers an `Update` with the new state of the Note.

## Consequences

- Our own pending quotes show the quote card to their author straight away.
  The API has no pending or rejected state yet.
- An author who revokes an approval later (a `Delete` of the authorization)
  does not remove our quote.
- Quotes from Ghost cannot be edited, and deleting one does not send the
  quoted author anything beyond the usual `Delete`.

## References

- [FEP-044f: Consent-respecting quote posts](https://w3id.org/fep/044f)
- [ADR-0014: Approve Quote Requests Automatically](0014-automatic-quote-approval.md)
- [ADR-0015: Show Only Approved Quotes](0015-show-approved-quotes.md)
