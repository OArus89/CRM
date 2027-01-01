# How agents build MotoService CRM

This document defines how AI coding agents and the human owner build the product together. Architecture is in [architecture.md](architecture.md), and releases are in [release-process.md](release-process.md).

## 1. Principles

- **The spec is the source of truth.** Every change traces back to requirement IDs.
- **Contract first:**
  - The OpenAPI contract (`packages/contracts/openapi.json`) is the boundary between the server, the web client and the Android app.
  - It changes in reviewed PRs, and both clients are regenerated from it.
- **Invariants are executable:** types, database constraints, lint rules and tests. CI catches agent mistakes, so nothing depends on a reviewer remembering every rule.
- **Small vertical slices, one per PR.** Contracts come before parallel work.
- **Humans decide:**
  - the open questions (spec §19, architecture §19);
  - ADRs;
  - promotion to stable (merges are the lead's, after green CI and a reviewer pass);
  - any workflow change that names the `stable` environment or uses its secrets;
  - anything that needs a physical phone, a PC browser, or a real server box;
  - any change on the test server (`ladoga-staging`) beyond MotoService's own unit, user, directories and ports.

## 2. Roles

| Role | Who | Responsibilities |
|---|---|---|
| Owner | human | answers open decisions; tests canaries on the test server and decides stable promotions; runs the manual checklist; may review any PR |
| Lead | the main Claude Code session, working with the owner | feature specs, backlog, ADRs, contracts PRs, assigning issues, integrating results, merging PRs |
| Implementer: TypeScript | one Claude Code session or Orca worker per issue, in its own git worktree | server, API, web client |
| Implementer: Android | the same, for `apps/android` | Kotlin/Compose app features against the generated client |
| Reviewer | a separate agent that sees the diff and the issue, but not the implementer's reasoning | checks the diff against the CLAUDE.md invariants and the acceptance criteria (`/code-review`) |
| QA | agent | E2E scenarios from spec §5, the spec §15 critical cases, upgrade fixtures, scanning image fixtures |

## 3. From spec to code

1. **Translate the spec into English** under `docs/spec/`:
   - one file per module, plus a glossary that maps Russian domain terms to code names (Заказ-наряд → work order → `work_orders`);
   - the Russian original stays frozen in `docs/spec/source/`.
2. **Write a feature spec per module,** `docs/modules/<module>.md`, covering:
   - the scope for the target release;
   - data model changes, routes, permissions and status rules;
   - which screens exist on the web and which in the app;
   - acceptance criteria written as Given/When/Then;
   - the Russian UI copy for the key screens.
3. **Create GitHub Issues** from the feature spec, using the issue template. Each issue records:
   - requirement IDs, release (R0–R4), priority (P0–P2), module and client (server / web / android);
   - acceptance criteria and dependencies;
   - whether it touches the schema.
4. **The lead opens one contracts PR per module.** It contains:
   - the migration and the Drizzle schema;
   - the zod schemas and route stubs with permission codes;
   - the regenerated `openapi.json` and TypeScript/Kotlin clients;
   - test-data factories.

   Feature work on the module starts after it merges.
5. **Implementers take feature issues in parallel.**
   - Server use cases come first where a client depends on them.
   - Then web and Android issues run side by side against the merged contract.
   - Each issue is a vertical slice within its client: logic, UI, tests and docs.
6. **Merge:** a reviewer pass with its findings fixed, then green CI, then the lead's squash merge. The canary build then ships automatically, and the owner tests it on the test server.

## 4. Task contract

An implementer starts by reading CLAUDE.md, its issue, the module doc, and the spec sections the issue cites.

**Definition of done** (also the checklist in the PR template):
- [ ] Every acceptance criterion has a test:
  - unit tests for domain logic and ViewModels;
  - integration tests for use cases, against real SQLite;
  - E2E or instrumented tests for user-visible flows.
- [ ] New routes declare their permissions, and the permission matrix covers them.
- [ ] Mutations:
  - each runs as a single synchronous transaction;
  - posting operations take an idempotency key;
  - updates check `version`.
- [ ] API changes:
  - `openapi.json` and the clients are regenerated, never hand-edited;
  - nothing breaks `/api/v1`, and oasdiff is green.
- [ ] Money goes through the domain helpers. No floating point.
- [ ] Audited entities write audit entries.
- [ ] UI strings:
  - web strings are in `packages/i18n`, and screens work at 360 px;
  - Android strings are in `res/values/strings.xml`, with large touch targets.
- [ ] No OS-specific server code outside `apps/server/src/host/`, `apps/launcher/` and `packaging/`.
- [ ] Any migration is new (shipped migrations are never edited), and the upgrade test passes.
- [ ] Docs are updated: the module doc, plus an ADR if a decision changed.
- [ ] The PR title is a Conventional Commit, and the body lists the requirement IDs.

## 5. Running agents in parallel

- **One issue = one branch = one worktree = one PR.**
- **Schema and contract changes are serialized:**
  - Only contracts PRs and issues marked "touches schema" change `packages/db` or the route schemas.
  - At most one of them is open at a time.
  - Regenerate the migration, `openapi.json` and the clients after rebasing on `main`, because generated files conflict between branches.
- **Shared registries are split per module.** The route registry, permission registry, navigation, the Russian catalog and Android navigation are each split into per-module files collected by an index. Modules add files instead of editing a shared one.
- **Parallelize only issues whose dependencies are merged.** Two to four concurrent implementers suit a codebase this size; more causes merge churn.
- **The task graph lives in GitHub Issues** (dependencies, labels, one milestone per release), not in chat, so any session can pick up the work.

## 6. Executable guardrails (built in Phases 0–1)

| Invariant | Guardrail |
|---|---|
| Every route declares permissions | a test that walks the registered routes |
| The API never breaks older apps | oasdiff against every earlier release and the PR's base (the api-compat job); the previous stable APK's smoke test in the canary pipeline |
| Generated code matches the contract | CI regenerates `openapi.json` and both clients and fails on any diff |
| No floating-point money | branded `Money` type; lint ban on float parsing in money code |
| Posted documents and the audit log are immutable | SQLite triggers + tests |
| No `await` inside a transaction | the transaction helper's type rejects functions that return a Promise |
| Shipped migrations never change | CI compares them with every release tag (`pnpm check:migrations`) |
| UI strings only in catalogs | `react/jsx-no-literals` (web); Android Lint `HardcodedText` as an error |
| Code and comments in English | a CI script fails on Cyrillic in source files outside `packages/i18n`, `apps/android/**/res/values*/strings.xml` and test fixtures |
| No cross-workshop references | composite foreign keys + a test |
| Success only after the server confirms | `@typescript-eslint/no-floating-promises`; E2E tests with injected server errors |
| Concurrent edits never overwrite each other | a `version` check in the update helper + a test |
| Only paired devices reach the API | an integration test calls every route without a device credential and expects a rejection |
| The app trusts only the workshop CA | network security config without cleartext; an instrumented test against a server with a different CA |
| OS-specific code stays in the host layer | lint bans `process.platform` and `node:child_process` outside `apps/server/src/host/`, `apps/launcher/` and `packaging/`; the test suite also runs on Windows |
| Updates can't brick a server | the launcher rollback test with a broken bundle (canary pipeline) |

## 7. Build order

### Phase 0: walking skeleton (R0; sequential, the lead plus one or two implementers)

1. **Monorepo:**
   - pnpm, strict TypeScript, lint and format, Vitest, `.gitattributes` (LF).
   - A Gradle skeleton in `apps/android`.
   - `ci.yml` with the static, test (ubuntu + windows) and android jobs.
   - Protecting `main`: a `prepare` script enables the pre-push hook from `.githooks/`, and a repository ruleset enforces PRs and `ci-ok` on GitHub (release-process §1).
2. **Server skeleton:**
   - Fastify over HTTPS with a certificate from a generated CA, the HTTP bootstrap page, `GET /api/v1/meta`, and the OpenAPI export with client generation.
   - Configurable ports and listen address (architecture §6).
   - A web page served by the server, with a Playwright smoke test.
3. **Linux bundle and installation:**
   - The self-contained bundle (Node runtime + server + addon + web assets) and the launcher.
   - `install.sh`, which never prompts (every answer is a flag), and the systemd unit.
   - An install test on the CI runner.
4. **Self-updater and canary:**
   - Signed manifests on the rolling `channel-canary` release, and prerelease publishing.
   - Update-path and rollback tests.
   - **Test server:**
     - An agent runs `sudo ./install.sh` on `ladoga-staging` once: `--channel canary --listen 192.168.1.236`, ports 8443/8088; the CRM moved to 443 (#70). No feed token: the Releases are public.
     - Privileged commands go through `scripts/dev/test-server-sudo.ps1`, which takes the sudo password from Windows Credential Manager (CLAUDE.md, Test server).
     - From then on the server follows canary by itself.
     - Agents never change anything on that host outside MotoService's own user, directories, unit and ports (release-process §3).
5. **Android skeleton:**
   - QR pairing with the pinned CA against the dev/test server.
   - A CameraX + ML Kit scan screen that calls a stub of `scan/resolve`.
   - The APK built in CI and embedded in the server bundle.
   - The update prompt from the server.
6. **Spikes:**
   - better-sqlite3 vs `node:sqlite`;
   - linux-arm64 builds;
   - DNS-SD discovery on typical routers;
   - ML Kit speed on a budget phone;
   - the PC CA-import helper and name-constraint enforcement in Chrome/Edge.
7. **Translate the spec** into `docs/spec/`.

**Exit:** a trivial change merged to `main` causes:
1. a canary release;
2. the test Linux server updating itself;
3. the test phone updating its app from the server;
4. a scanned printed QR code opening a record through the API.

### Phase 1: foundation (R0)

- **DB platform:** connection, migration runner with pre-migration backup, transaction helper, idempotency, audit, optimistic concurrency, schema guard, change events (SSE).
- **Backups:** backup and restore, plus safe mode.
- **Auth:**
  - the first sign-in in the browser as `admin` / `admin`, then the setup (workshop, owner, new password, timezone, backup destination);
  - login, sessions, PIN, auto-lock;
  - users, the permission registry and role presets;
  - the route guard and matrix tests.
- **Devices:** the bootstrap page, PC pairing, phone pairing by QR, DNS-SD, the device list and revocation.
- **Updates UI:** channel selection, the install schedule, client warnings, a view of update history and failures.
- **Web shell:**
  - theme and responsive layout with the spec §4 navigation: all 11 sections, with a placeholder for those not built yet;
  - the Russian catalog and formatters;
  - scan-aware inputs for USB scanners;
  - print-view scaffolding.
- **App shell:** pairing, sign-in with PIN or fingerprint, user switching, the update prompt, the upload queue, theme and strings, the scanner screen.

**Parallel tracks:** the DB platform alongside the web shell and the app shell; then auth alongside backups; devices and the updates UI after auth.

### Phase 2: R1 workshop core

```
clients ──► vehicles + readings ──┐
services (price list) ────────────┴─► work orders ──► payments ──► service history ──► dashboard
                                            └──► Android: mobile workspace (my orders, status,
                                                 comments, photos, scanning work-order tags and VIN labels)
```

- Clients and services start in parallel.
- Work orders split into issues: core + status machine; items + totals; assignments; status history; print view.
- The Android mobile workspace follows the work-order contract.
- QA writes the E2E tests for spec scenarios A and B alongside.
- **Production image** (O11): Ubuntu Server LTS with MotoService installed by `install.sh --channel stable --no-start`. The workshop CA, the database with its default owner and the install ID are created on the customer's first boot, never in the image (architecture §6). The pilot runs on it.

**Exit:**
1. the spec §17 MVP criteria, as adapted for this edition;
2. a pilot on a real server box installed from the production image, with synthetic data;
3. the manual checklist;
4. promotion to stable.

### Phase 3 and later

- **R2, parts trade:** web catalog and documents; in the app, product scanning for stock receipt, counts and order/sale lines.
- **R3, vehicle sales and storage:** in the app, storage intake/pickup with photos and place labels.
- **R4, automation;** plus the optional Docker image (O9).

Each module starts with its feature spec and contracts PR.

## 8. Tooling

- Orca workers, or parallel Claude Code sessions with git worktrees, both fit this model.
- Reviewer passes use `/code-review`, and all tests run in GitHub Actions. Keep workflows quick: path filters behind one aggregate check (release-process §2).
- **Before opening a PR:**
  - TypeScript implementers run `pnpm lint && pnpm typecheck && pnpm test`.
  - Android implementers run `./gradlew test` and the lint tasks.
  - Emulator tests run in CI.
- **Checks on real devices stay with the owner:** phones, PC browsers, and fresh installs on a server box. Agents prepare the build and the checklist; the owner runs it and records the result on the release issue.
