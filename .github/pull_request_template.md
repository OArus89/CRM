Closes #

**Requirements:** <!-- spec IDs, for example WO-003, §9.4 -->

## What and why

## Definition of done (docs/agent-workflow.md §4)

Tick what applies; write "n/a" next to what doesn't.

- [ ] Every acceptance criterion has a test (unit; integration against real SQLite; E2E or instrumented).
- [ ] New routes declare their permissions, and the permission matrix covers them.
- [ ] Mutations run as one synchronous transaction; postings take an idempotency key; updates check `version`.
- [ ] API changes: `openapi.json` and the clients are regenerated, never hand-edited; oasdiff is green.
- [ ] Money goes through the domain helpers. No floating point.
- [ ] Audited entities write audit entries.
- [ ] UI strings are in the catalogs (`packages/i18n`, `strings.xml`); web screens work at 360 px; touch targets are large.
- [ ] No OS-specific server code outside `apps/server/src/host/` and `packaging/`.
- [ ] Any migration is new, and the upgrade test passes.
- [ ] Docs are updated: the module doc, plus an ADR if a decision changed.
- [ ] The title is a Conventional Commit.
