# Show Only Approved Quotes

## Status

Proposed

## Context

Remote quote posts (FEP-044f) point at the quoted post with `quote` and, once
the quoted author approved them, at a `QuoteAuthorization` with
`quoteAuthorization`. Servers without quote support still render the post,
because the quoting server adds a `<p class="quote-inline">RE: …</p>` link to
the content.

A post can claim to quote anything. The quoted author's consent exists only if
their server published an authorization for this exact quote.

## Decision

- When we first store a remote post, `PostService.getByApId` checks for a
  quote. With a `quoteAuthorization`, it fetches the quoted post and verifies
  the authorization with `@fedify/interaction-controls`: same origin as the
  quoted author, matching id, quoting object and target. Only then does it
  store the quoted post's id in `posts.quote`.
- Quotes without an authorization, or with one that fails verification, are
  stored as plain posts. Their content keeps the inline "RE:" link.
- The quoted post is fetched without resolving its own quote. Resolution stops
  after one level, which also rules out cycles.
- `posts.quote` is a nullable column without a foreign key. MySQL can't add a
  foreign key to the large `posts` table without copying it, so the migration
  is an instant `ADD COLUMN`. Reads join on the quoted post's id, so a quote of
  a post that no longer exists reads as no quote.
- Mastodon sends the `Create` while a quote is still pending and an `Update`
  carrying the `quoteAuthorization` once the quoted author approves. When the
  author of a stored post sends an `Update` for it, `UpdateHandler` passes it to
  `PostService.attachApprovedQuote`, which runs the same verification and sets
  `posts.quote` if the post has no quote yet. The rest of the update (content,
  attachments) is still ignored.
- Read endpoints (feed, profile posts, likes, thread, single post) select
  `posts.quote` and load the quoted posts for a page in one query through
  `QuotedPostView`. The API returns them as `quote` on `PostDTO`. Deleted posts
  and posts by accounts or domains the viewer blocked come back as `null`.
- Saving a post with a newly verified quote emits `PostQuotedEvent`, both on
  first store and when an `Update` attaches the approval later.
  `NotificationEventService` turns it into a `quote` notification for the
  quoted author when that author is one of our users.

## Consequences

- Clients render a quote card when `quote` is set and can hide the
  `quote-inline` paragraph in that case.
- We verify once per post. After a quote is attached, later `Update`s do not
  touch it, so a revoked authorization keeps the quote.
- Posts fetched live from a remote outbox for a profile page are not stored,
  so they always have `quote: null`.

## References

- [FEP-044f: Consent-respecting quote posts](https://w3id.org/fep/044f)
- [ADR-0014: Approve Quote Requests Automatically](0014-automatic-quote-approval.md)
