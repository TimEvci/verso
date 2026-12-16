# Kinds of critical path

| Kind | What counts | What does not |
|---|---|---|
| money | Code that creates, changes or records a charge, refund, payout, invoice, booking or ledger entry; webhook handlers of a payment provider; price and tax config. | A page or report that only shows money. |
| schema | The schema file, migrations, `db push` or migrate steps, backfills, index scripts. | Queries that only read. |
| auth | Login, sessions, API keys, roles and permission checks, tenant isolation. | A page behind a guard. |
| secrets | Where secrets are mapped into a runtime: workflow `secrets.*`, deploy env config. | `.env.example` with no values. |
| deploy | Workflows and scripts that deploy, publish or release; Dockerfiles and platform config of a production service. | Preview and test deploys, unless they share production credentials. |
| data | Deletes, exports, retention jobs, anything that touches another person's data. | Seed data and fixtures. |

When unsure, declare it: a false alarm costs one approval, a miss can cost production.
