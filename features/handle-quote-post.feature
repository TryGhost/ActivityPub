Feature: Quote posts in the feed
  Posts that quote another post carry the quoted post in the feed, but only
  when the quoted author approved the quote with a QuoteAuthorization
  (FEP-044f).

  Background:
    Given we are following "Alice"
    And an Actor "Person(Bob)"
    And "Bob" has a note "Original"

  Scenario: An approved quote includes the quoted post
    Given "Alice" quotes "Original" in "Quote" with approval
    When "Alice" sends "Quote" to the Inbox
    Then the note "Quote" in our feed quotes "Original"

  Scenario: A quote without approval is shown as a plain post
    Given "Alice" quotes "Original" in "Quote" without approval
    When "Alice" sends "Quote" to the Inbox
    Then the note "Quote" in our feed has no quote

  Scenario: A quote approved after it was posted gains the quoted post
    Given "Alice" quotes "Original" in "Quote" without approval
    And "Alice" sends "Quote" to the Inbox
    And the note "Quote" in our feed has no quote
    And "Alice" updates "Quote" after "Original" approves the quote as "Approval"
    When "Alice" sends "Approval" to the Inbox
    Then the note "Quote" in our feed quotes "Original"
