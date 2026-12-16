# Tests that guard nothing

Keep a test only when it changes only when the intended behavior changes, and fails only when it regresses. Remove a test that depends on:

- **the past**: it asserts that removed code stays gone.
- **nothing**: no change to the code can make it fail. It tests the framework, asserts what a mock returns, or asserts what the type system guarantees.
- **the implementation**: it derives the expected value with the code's own logic, or asserts private state, call order or which helper ran.
- **a copy**: another test guards the same behavior.

Rewrite a test against the behavior when it also guards something real. Delete production code that existed only for removed tests.
