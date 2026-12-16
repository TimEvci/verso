# Schema and stored data

A schema change is a change to stored data: a migration, a `db push`, a backfill, a new required field, or a changed enum.

- Test the change against data in the old shape: seed rows as the old code wrote them, apply the change, and assert the new code reads them.
- Expand, then contract. First add the new shape beside the old, so the old code still runs. Move the data. Remove the old shape in a later release.
- A destructive step (drop a column, change a type, delete rows) gets its own release, and its own test that the data it removes is no longer read.
- A backfill runs dry by default, prints what it would change, and is idempotent: a second run changes nothing.
- Name the release order in the PR: what must run before the deploy, and what after.
