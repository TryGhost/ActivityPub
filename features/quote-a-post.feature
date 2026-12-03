Feature: Quoting posts
  We quote a post by asking its author for approval (FEP-044f). The quote
  goes out at once and links to the quoted post. Once the author answers, we
  tell our followers whether the quote stands.

  Background:
    Given we are followed by "Alice"
    And an Actor "Person(Bob)"
    And "Bob" has a note "Original" that anyone can quote
    And we quote "Original" in "Quote" with the content
      """
      My take
      """

  Scenario: The quoted author approves our quote
    Given our quote "Quote" is waiting for "Original"
    And "Bob" receives a QuoteRequest for "Quote"
    When "Bob" accepts the quote of "Original"
    Then "Alice" receives an Update approving "Quote"

  Scenario: The quoted author rejects our quote
    Given "Bob" receives a QuoteRequest for "Quote"
    When "Bob" rejects the quote
    Then "Alice" receives an Update dropping the quote from "Quote"

  Scenario: We cannot quote a post whose author does not allow it
    Given "Bob" has a note "Closed"
    When we quote "Closed" in "Refused" with the content
      """
      My take
      """
    Then the request is rejected with a 403
