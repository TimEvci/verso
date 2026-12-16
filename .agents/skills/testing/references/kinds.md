# Kinds of test

Top to bottom: take the first kind that can guard the behavior.

| The behavior | Kind | Notes |
|---|---|---|
| Crosses a database, a payment provider, a webhook, a queue or an auth guard | Integration | Real database in a container or a throwaway schema. Fake the outside service at its HTTP edge, not inside your code. |
| A flow a person clicks through | End to end | Browser automation against a seeded app. One test per flow, not per field. |
| Visual appearance of a page or component that must not drift | Visual regression | Playwright `toHaveScreenshot` on seeded states. Review each baseline update as a change of behavior. |
| Layout invariants across widths, text lengths and UI states | Layout property | Assert no overflow across widths 320 to 1600 px, long strings, empty and error states, and dark mode. |
| Rendered accessibility (contrast, roles, labels, focus) | Accessibility | Run `axe-core` against rendered pages and interactive states; pair with static lint ([checks.md](checks.md)). |
| Pure logic with many inputs: money math, parsing, sorting, dates | Property | State the rule (round trip, totals add up, order is stable) and let the tool find inputs. Keep each failing seed as a fixed case. |
| A lifecycle with rules over sequences of actions: an order, a subscription, an invoice | Model | Generate action sequences and compare the real system with a small model of it. |
| An output others depend on: a public API, an email, an outgoing request, a document | Golden | Compare with a stored file. Review each update to the file as a change of behavior. |
| How an outside service really behaves, which your fake must copy | Contract or differential | Run the same scenario on the fake and on the provider's sandbox, and compare. Run the sandbox half on a schedule, not on every PR. |
| A value the compiler must refuse, such as cents where whole units go | Type | Assert that the wrong code does not compile. |
| A small pure function with a few cases | Unit | Next to the code. |

A rule that holds without running the code is a check, not a test ([checks.md](checks.md)).
