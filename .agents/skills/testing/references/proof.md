# Proof per kind of change

| Change | Proof |
|---|---|
| Bug fix | A regression test that fails before the fix and passes after. |
| Behavior or feature | A test per acceptance criterion, each seen failing without the change. |
| Visual change: spacing, colour, copy | Screenshots before and after. |
| Interaction change | A screen recording of the flow. |
| Money path | The approved invariants as named tests, with integration tests ([money.md](money.md)). |
| Schema or stored data | A test of the change against data in the old shape ([schema.md](schema.md)). |
| Refactor with no behavior change | The check command passes, and no test changed. |
| Architecture change | A review from a separate reviewer thread. |

A test that passes before the change proves nothing about it.

Screenshots prove a single visual change to the human. When the same visual verdict repeats, turn it into a UI check or test ([checks.md](checks.md), [kinds.md](kinds.md)).
