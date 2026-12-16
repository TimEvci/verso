# Money paths

A money path moves, records or reports money: charges, refunds, payouts, invoices, credit notes, bookings, bookkeeping exports.

## Invariants first

Before the code, write the invariants as named test cases and send the list to the user for approval. Build and prove them while you wait. Merge only after the user approves the list. Examples:

- a payment is charged at most once per order
- every charge has exactly one booking record
- refunds on an order never exceed its charges
- an invoice total equals the sum of its lines, tax included
- a retried request changes nothing the first one did not

## How to test them

- Amounts are integers in the smallest unit, with the currency next to them. Never floats. Add a type test where the language allows it.
- Idempotency: send each request twice with the same key, and assert one effect.
- Webhooks: deliver each event twice, out of order, and late. Assert the end state is the same as one delivery in order.
- Failure halfway: make the second of two writes fail, and assert nothing is left half done, or that a retry finishes it.
- Rounding and tax: property tests over many amounts, rates and line counts, for the invariants above.
- Run the integration tests against the provider's fake, and a contract test against its sandbox on a schedule ([kinds.md](kinds.md)).
- Never use real customer data or live keys in a test.
