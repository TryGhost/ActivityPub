Feature: Quote requests
  Other servers ask permission before quoting our posts (FEP-044f). We approve
  quotes of posts that allow them automatically and publish an authorization
  that anyone can fetch.

  Background:
    Given an Actor "Person(Alice)"
    And we create a note "Note" with the content
      """
      Quote me
      """

  Scenario: Our notes allow anyone to quote them
    Then the object "Note" allows anyone to quote it

  Scenario: A quote request for our note is approved
    When "Alice" asks to quote "Note"
    Then "Alice" receives an Accept for the quote request
    And the quote authorization approves the quote of "Note"

  Scenario: An approved quote of our note is in our notifications
    Given "Alice" asks to quote "Note"
    And "Alice" receives an Accept for the quote request
    When "Alice" publishes the approved quote
    Then the quote is in our notifications
