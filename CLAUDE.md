# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project status

Phase 0, the walking skeleton, is in progress: the R0 milestone in GitHub Issues tracks it (build order in `docs/agent-workflow.md` §7). So far the repository holds the TypeScript tooling, `packages/domain`, the Android skeleton (pairing with the owner's QR code, which pins the CA and stores a device credential the Keystore seals; signing in and out; dropping a revoked pairing; a CameraX + ML Kit scan screen; the generated API client; updating itself from the server; «О программе» with the licences of its libraries), `packages/db` (opening the database, migrations under the schema guard, transactions, Drizzle, the first migration with the platform tables `workshops`, `operations` and `audit_log`, and the helpers for idempotency, optimistic concurrency and the audit log; the server opens the database at start-up and undoes what a failed update did to it, ADR 0002), the server skeleton (HTTPS with the workshop CA, the bootstrap page with the CA and the APK, `GET /api/v1/meta`, a stub of `POST /api/v1/scan/resolve`, the OpenAPI export), authentication on the server (users, permission sets, devices and sessions in migration 0002, the permission catalog and role presets, the route guard, sign-in and sign-out), first-run setup (a new server makes the owner `admin` / `admin`, who must choose a password first: `POST /api/v1/setup/finish` and the web's setup form; migration 0005), devices (a browser pairs as a PC by signing in; pairing codes for phones in migration 0004; the device list and revocation; the web's Settings → Устройства), the web shell (`apps/web`, `packages/ui`: the spec §4 menu with a placeholder for each section not built yet, the sign-in screen and sign-out, the formatters in `packages/i18n`, USB scanner input; Playwright in `e2e/`, which sets its server up first and signs each test in), the Linux release: bundle, launcher (`apps/launcher`), `install.sh` and the systemd unit (`packaging/`), and the server's self-updater (`apps/server/src/updates/`), and backups (`apps/server/src/backups/`: the archive and its check, the daily backup and its retention, and Settings → Резервные копии, where the owner makes one now, downloads one, and restores one, which the server carries out as it restarts; the safe mode a damaged database starts, and restoring onto a replacement server, both signed in as admin, from a backup on the server or a file the browser uploads; #75 goes on with a second destination). R1 has begun, module by module from a feature spec in `docs/modules/`: clients and vehicles, with their readings, on the server (migrations 0006–0007, `packages/api/src/modules/clients/` and `vehicles/`), in the web (`apps/web/src/clients/` and `vehicles/`) and, for a scanned vehicle, in the app; then services, the price list, on the server (migration 0008, `packages/api/src/modules/services/`) and in the web (Settings → Прайс-лист, `apps/web/src/services/`); then users, on the server (`packages/api/src/modules/users/`: staff accounts, resets, deactivation and sessions, and the carry-over of passwords, logins and permission sets through a restore, #87), with the web's «Сотрудники» to come (#154); then work orders: their contracts (the tables, counters and triggers of migrations 0009–0010, the statuses, moves and amounts in `packages/domain/src/work-orders.ts`, and the permission codes with their names), and the server core in `packages/api/src/modules/work-orders/` (intake, with the client–vehicle check, the number and the readings; the card; the list, with its scope, search and paging; edits; assignments and the assignees; and the scan of a work-order label), while statuses, lines and money, and comments and the change log are still to come (#160–#162), their routes answering 501 until then; and the workshop's print details (#163), which the printed documents carry, on the server (`packages/api/src/modules/workshop/`) and in the web (Settings → Реквизиты для печати, `apps/web/src/workshop/`). Documents:
- `docs/spec/`: the product and technical spec, in English: one file per module, and a glossary of Russian domain terms and code names. It is the source of truth for business rules. Cite its section and requirement IDs when implementing (e.g. §9.4, `WO-003`). The Russian original, `docs/spec/source/motoservice-prd-technical-spec-v1.md`, is frozen; if the two ever disagree, the original wins.
- `docs/architecture.md`: the platform decisions (§2), stack, decisions D1–D9, process model, TLS and pairing, the update mechanism, data and security model, the Android app, scanning, the spec deviations (§17) and the open decisions (§19).
- `docs/release-process.md`: the Git workflow, CI jobs, canary and stable channels, signed update feed, keys, manual checklist, migrations.
- `docs/agent-workflow.md`: roles, the spec → issue → PR pipeline, definition of done, parallel-work rules, guardrails, build order.
- `docs/modules/`: the feature specs, one per module (agent-workflow §3): scope, data, rules, permissions, routes, screens and acceptance criteria. R1 has `clients.md`, `vehicles.md`, `services.md`, `users.md` and `work-orders.md` so far.

Key points:
- **First edition:**
  - a Linux server on the workshop LAN;
  - the full CRM in a browser on Windows PCs;
  - a native Android app for the mobile workspace and camera scanning.

  It replaces the cloud stack proposed in spec §8.
- **Open decisions** (spec §19, architecture §19): ask the owner or keep the behaviour configurable. Never pick an answer silently.
- **Public repository:** `github.com/OArus89/CRM`, under AGPL-3.0-only. Anyone can read every commit, so never commit secrets, signing keys, tokens or real customer/workshop data; all test data is synthetic.
- **Customers:** plan for several customer workshops, each running its own server.

## Commands

- **Use pnpm only, never npm or npx.**
  - `devEngines` in `package.json` makes pnpm download Node.js 26 LTS (the server's runtime) for every script, whatever Node is installed globally.
  - npm rejects that setting, so npm and npx commands fail in this repository. Run tools with `pnpm exec <tool>`.
- `pnpm install`: also points git at `.githooks/` (the `prepare` script).
- `pnpm lint`: ESLint, then `scripts/check-cyrillic.mjs`, which fails on Cyrillic outside the string catalogs and test fixtures.
- `pnpm typecheck`: `tsc -b` over the project references in `tsconfig.json`. Add every new package there.
- `pnpm test`: Vitest across the workspace.
  - One package: `pnpm --filter @motoservice/domain test`.
  - One file or pattern: `pnpm --filter @motoservice/domain test money`. Don't put `--` before the pattern: pnpm passes it through, and Vitest then ignores the pattern.
- `pnpm format` / `pnpm format:check`: Prettier for code and config. Markdown isn't formatted.
- **Android** (`apps/android`): the Gradle wrapper, with JDK 21 and the Android SDK. On the development PC they are in `D:\tools`, so in Git Bash prefix the commands with `JAVA_HOME=/d/tools/jdk-21 ANDROID_HOME=D:/tools/android-sdk`.
  - What CI runs: `./gradlew lint testDebugUnitTest assembleDebug ktlintCheck detekt :buildSrc:test releaseThirdPartyNotices`.
  - `buildSrc` holds the build logic: the licence notices (#44), which every build writes into the APK's assets, for «О программе», from the libraries' POMs and files and from `apps/android/licences/`. The build fails on a licence it doesn't know, or a text it lacks (`apps/android/licences/README.md`).
  - One test class: `./gradlew testDebugUnitTest --tests '*AppVersionTest'`. `./gradlew ktlintFormat` fixes formatting.
  - `assembleRelease` makes an unsigned APK, which `pnpm bundle` refuses. Only `canary.yml` signs it, with `apksigner` and the key in the secrets `ANDROID_KEYSTORE` and `ANDROID_KEYSTORE_PASSWORD`: Gradle never sees the key.
  - Instrumented tests, on a running emulator or a connected phone: `./gradlew connectedDebugAndroidTest`. CI runs them on API 26 and 35 (the `android-device` job).
  - `test-fixtures/` holds what the server's and the app's tests share: the pairing QR format and barcode images. After a change to the format: `UPDATE_FIXTURES=1 pnpm --filter @motoservice/server test barcode`.
  - Kotlin has no string-literal lint like the web's, so `pnpm lint`'s Cyrillic check is what keeps UI text in `strings.xml`.
- `pnpm dev`: the server in watch mode and the Vite dev server, side by side.
  - The web client with hot reload: http://localhost:5173. Vite passes `/api` on to the server.
  - The server: HTTPS on https://localhost:8443, with a development workshop CA in `apps/server/.data/tls/`. The bootstrap page with the CA download is on http://localhost:8088.
  - Settings, read by both: `MOTOSERVICE_HTTPS_PORT`, `MOTOSERVICE_BOOTSTRAP_PORT`, `MOTOSERVICE_LISTEN`, `MOTOSERVICE_DATA_DIR`, `MOTOSERVICE_WEB_DIR`, `MOTOSERVICE_APP_DIR` (the app the server offers phones; by default the one in `dist/bundle/app`).
- `pnpm build`: builds the web client into `apps/web/dist`, which the server then serves at https://localhost:8443.
- `pnpm test:e2e`: Playwright against the server with the built web client, at 1366 and 360 px.
  - Run `pnpm build` first.
  - Once per machine: `pnpm --filter @motoservice/e2e exec playwright install --only-shell chromium`.
  - Tests take UI text from `@motoservice/i18n`, never as literals.
  - Runs at once from separate worktrees need ports apart: `E2E_PORT_OFFSET=100 pnpm test:e2e` moves the second run's (a multiple of 100 below 1000). One worktree can run only one at a time.
- **Migrations** (`packages/db`): change `packages/db/src/schema.ts`, then `pnpm --filter @motoservice/db exec drizzle-kit generate --name <name>`. Add `STRICT` to each `CREATE TABLE` in the new file before committing it (a test fails otherwise), and put triggers in a custom migration (`--custom`). Never edit a migration that shipped: `pnpm check:migrations` compares them with the release tags (fetch them first).
- `pnpm api:generate`: rewrites, from the routes, `packages/contracts/openapi.json`, the TypeScript client types (`packages/contracts/src/openapi.gen.ts`) and the Android app's Kotlin client (`apps/android/app/src/main/kotlin/ru/motoservice/crm/api/generated/`). Run it after changing a route or schema; CI fails when any of them is stale.
- `pnpm bundle`: builds the web client, then the server bundle in `dist/bundle/` and the launcher in `dist/launcher/` (architecture §6).
  - `MOTOSERVICE_VERSION` sets the version; the default is `0.0.0-dev`.
  - `MOTOSERVICE_PLATFORM` sets the platform: `linux-x64` (the default) or `linux-arm64`. Any machine builds either; releases ship only linux-x64 so far (ADR 0003, #107).
  - `MOTOSERVICE_APK_DIR` adds the app: the output directory of the Android release build of that version (architecture §6).
  - The Node runtime is downloaded once and checked against the SHA-256 in `packaging/node-runtime.json`.
- `pnpm package:linux`: `pnpm bundle`, then the release tarball `dist/motoservice-<version>-<platform>.tar.gz` (and its `.sha256`), with `install.sh` and the systemd unit.
  - The tarball sets its own modes and owners, so it can be built on Windows too.
  - `install.sh` and the systemd unit are checked only in CI (the package job), on a real systemd.

**TypeScript conventions** (`tsconfig.base.json`):
- Packages export their TypeScript source (`"exports": "./src/index.ts"`). Nothing is compiled per package: Vitest, Vite and the server bundler read the source directly.
- Relative imports carry the `.ts` extension (`NodeNext` resolution).
- Only erasable syntax (`erasableSyntaxOnly`): no `enum`, no `namespace`, no constructor parameter properties. Node 26 can then run any file as is.
- `noUncheckedIndexedAccess` is on, and `types` is empty unless a package opts in. `packages/domain` can't see Node APIs at all.

## Language rules

- **Russian:** every user-facing UI string, and only in the string catalogs: `packages/i18n` (web) and `apps/android/app/src/main/res/values/strings.xml` (app).
- **English:** everything else — code, identifiers, comments, commit messages, PRs, issues and documentation.
- **Exceptions:** the frozen Russian spec (`docs/spec/source/`), the Russian terms in the spec glossary and the UI copy its translation quotes, the in-app «Что нового» release notes, and Russian UI copy quoted in module docs.
- **Licence notices:** the `THIRD-PARTY-NOTICES.txt` of the server, the web client and the app stay in English, with English headings around the licences' own texts, though the UI shows them.

## Product

MotoService CRM is software for a 2–5 person motorcycle/powersports workshop.
- **Business lines (seven):** repair, maintenance (ТО), parts sales, vehicle sales, seasonal storage, tuning, and tire service.
- **Server:** a headless service on a Linux machine (x64, systemd) on the workshop LAN that holds all the data. It ships as our prepared Ubuntu Server image (O11); `install.sh` builds that image and sets up the test server.
- **Clients:**
  - Windows PCs run the full CRM in Chrome or Edge (PWA), with USB barcode scanners and browser printing.
  - Android phones run the native app for the mobile workspace: work orders, photos, and scanning barcodes, workshop QR labels and VIN labels.
- **Network:** no cloud and no internet exposure.
- **UI:** Russian, RUB by default, dark graphite/black with red accents.

## Architecture in brief

- **Server (`apps/server`, `packages/api`):**
  - Node.js LTS ships inside each self-contained version bundle.
  - Fastify serves REST under `/api/v1`, described by OpenAPI generated from the zod schemas. It also serves the web UI and the APK of the same release.
  - SQLite through better-sqlite3 and Drizzle.
  - Runs under systemd through a tiny launcher (`apps/launcher`) that starts the current version and rolls back a failed update.
- **Web client (`apps/web`):** React, TanStack Router + Query, `openapi-fetch` with types generated from `openapi.json`, shadcn/ui.
- **Android app (`apps/android`):** Kotlin, Jetpack Compose, CameraX + ML Kit (bundled model), OkHttp pinned to the workshop CA, an API client generated from `openapi.json`, Room, WorkManager.
- **TLS:**
  - The LAN uses HTTPS with a certificate authority the server generates for the workshop.
  - PCs install the CA once from the bootstrap page.
  - The app pins it when it scans the pairing QR.
- **Updates:** the server updates itself from GitHub Releases through signed channel manifests (canary/stable). Browsers reload, and phones update the app from the server.
- **Monorepo:** pnpm for TypeScript, Gradle for Android. Layout is in `docs/architecture.md` §16.
  - `packages/domain` holds pure business rules.
  - `packages/db` holds the schema and migrations.
  - `packages/contracts` holds the zod schemas and the generated `openapi.json`.

## Architectural invariants

These apply to every module. Breaking one is a bug even if the UI appears to work.

**Tenancy and security**
- **Workshop ID:**
  - Every business table has `workshop_id`, even though one install serves one workshop.
  - Composite foreign keys `(workshop_id, id)` block references across workshops.
  - A `workshop_id` sent by a client is never trusted.
- **Authorization is enforced in the server, never only in a client.**
  - Every API route declares `requires: [<permission codes>]`, or `public: true` for the setup's state and its list of backups, pairing, sign-in, meta and the app download, or `signedIn: true` for what any signed-in user may do, such as signing out. A route-walk test fails on any route without one.
  - The permission catalog and the role presets are code, in `packages/domain/src/permissions.ts`. A route may require only codes of the catalog.
  - Finance and cost fields are removed from responses on the server when the caller lacks the permission.
  - There is no RLS (SQLite). DB constraints and triggers enforce what they can.
- **Access:**
  - Permissions, not fixed roles. A user holds one or more permission sets; Owner, Receptionist, Mechanic, Seller/Storekeeper and Finance are presets.
  - Every request needs a paired-device credential plus a user session, except the public routes: 401 `DEVICE_NOT_PAIRED` without the first, 401 `UNAUTHENTICATED` without the second, 403 `FORBIDDEN` without the permission. A user who must change their password, such as a new server's `admin`, gets 403 `PASSWORD_CHANGE_REQUIRED` everywhere but the routes that change it (`servedBeforePasswordChange`). LAN traffic is HTTPS only.
  - A browser gets its device credential by signing in, which pairs it as a PC; a phone gets its credential from the owner's pairing QR code (architecture §7.3, §7.4).
- **Android app:**
  - It trusts only the pinned workshop CA for the server, never the system store, and never uses cleartext.
  - The device credential is encrypted with an Android Keystore key, and the local cache is wiped on sign-out and when the device is revoked.
- **Files:** served only through the authenticated API, after a permission and entity check. No public links. The app's APK isn't such a file: it is the public release artifact.

**API contract**
- **Generated contract:** `packages/contracts/openapi.json` is generated from the route schemas and committed. It and the generated TypeScript and Kotlin clients are never edited by hand.
- **Compatibility:**
  - Changes to `/api/v1` are additive only, and oasdiff enforces this. A breaking change needs `/api/v2`, with v1 kept for at least one stable release.
  - An older app must keep working with a newer server.

**Server operations**
- **Use cases:** the spec §11 operations (`create_work_order`, `change_work_order_status`, `approve_estimate`, `close_work_order`, `post_stock_receipt`, `post_sale`, `return_sale`, `register_payment`, `create_storage_contract`, `complete_storage_return`) are use cases in `packages/api`.
- **Transactions:**
  - Each mutation is one synchronous better-sqlite3 transaction.
  - **Never `await` inside a transaction.** Async work started inside one finishes after the commit. Do file IO before or after.
- **Idempotency:** postings take an `Idempotency-Key`, stored with the result in `operations`. A retry, including from the app's upload queue, returns the stored result and never double-posts.
- **Optimistic concurrency:** updates carry the row `version` they read. A mismatch returns CONFLICT; never overwrite silently.
- **The server is authoritative:** it computes all totals and balances and sets all timestamps. Clients never send totals.
- **Pre-migration backup:** the server makes one at start-up whenever migrations are pending, and records the change in `database-changes.json` first. The next server to start undoes the changes of a version that never became current (`docs/adr/0002-undoing-a-failed-update.md`).

**Portable server code**
- **Linux in production, Windows in development:** the server ships for Linux, but development and CI also run it on Windows.
- **Host layer:** OS-specific code (paths, service hooks, shell commands, `process.platform`) lives only in `apps/server/src/host/`, the launcher (`apps/launcher`) and `packaging/`. Lint enforces this.
- **Paths:** always `node:path`. Never assume a case-sensitive or a case-insensitive file system. Text files use LF line endings.
- **No host dependencies:** never depend on the host's timezone or locale. The workshop timezone is a setting.

**Document and ledger rules**
- **No deletes:** posted or closed documents are never physically deleted. Returns, refunds and cancellations are separate documents, not edits or deletions of the original.
- **Stock:**
  - Stock changes only through `stock_movements`, and the balance is derived from posted movements.
  - A correction is a document with a reason and an author.
  - Insufficient stock blocks a sale from posting unless the owner explicitly enabled another mode.
- **Payments:**
  - Payments are a separate entity linked to a document. The paid amount is posted payments minus refunds.
  - Closing a work order does not mean it is paid; debt is shown separately.
- **Estimates:** the proposed estimate, the approved estimate (versioned in `work_order_approvals`) and the actual total are stored separately.
- **Snapshots:** document lines copy the catalog name and price at the time of entry.
- **Client–vehicle check:** a work order's vehicle must belong to its client. `create_work_order` checks this at insert time; it is not an FK, because ownership can change later.
- **Readings:** mileage and engine hours are separate reading types with append-only history. A lower reading needs a special permission and a reason.
- **Uniqueness:**
  - A vehicle-for-sale unit can't be sold twice.
  - A storage location can't exceed its capacity on overlapping dates.
  - A duplicate VIN produces a warning.
- **Archiving:** archiving a client or vehicle never breaks historical documents.

**Types and schema**
- **Money:** INTEGER minor units (kopecks) through the domain `Money` type; never floating point.
- **Quantities and discounts:** quantities are INTEGER thousandths; discount percentages are basis points.
- **Time:** INTEGER epoch milliseconds, UTC, displayed in `workshops.timezone`. Dates without a time are `YYYY-MM-DD`.
- **Migrations:**
  - The schema changes only through committed migrations.
  - A migration shipped in any release, canary or stable, is never edited.
  - The server refuses to open a database whose schema is newer than the server.
- **Audit:**
  - `audit_log` is append-only and written in the same transaction as the change.
  - Changes to status, amount, payment or assignee record an author and a time.
  - Don't copy full personal data into the audit log.

**UI (both clients)**
- Show success only after the server confirms. A network error must never look like a saved change, and the user's input is kept.
- Strings come only from the catalogs. Lint enforces this with `react/jsx-no-literals` and Android `HardcodedText`.
- The web works at about 360 px. The app uses large touch targets.
- Web printing goes through print-view HTML pages and `window.print()`.

## Domain model

`docs/architecture.md` §9 and spec §10 give the logical schema and the table names to use (`work_orders`, `work_order_items`, `work_order_status_history`, `stock_movements`, `vehicle_stock`, `storage_contracts`, `payments`, `devices`, `audit_log`, etc.).

Tuning, tire service and maintenance are **work order types**, not separate modules. Work order types are repair, maintenance, tuning, tire service, diagnostics and other.

Status sets:
- **Work order:** `draft → accepted → diagnostics → awaiting_approval → awaiting_parts → in_progress → quality_check → ready → closed`, plus `on_hold` and `cancelled`. Transitions are rule-checked in `change_work_order_status` and logged to `work_order_status_history`.
- **Vehicle for sale** (`vehicle_stock`): `preparation`, `for_sale`, `reserved`, `sold`, `withdrawn`.
- **Storage contract:** `planned`, `active`, `extended`, `ready_for_pickup`, `returned`, `cancelled`.
- **Appointment:** awaiting confirmation, confirmed, arrived, completed, cancelled, no-show. The spec gives no status codes for these yet.

Scanned workshop labels encode `MS1:<type>:<id>`, never a URL or an IP address. `POST /api/v1/scan/resolve` maps any scanned code to an entity.

## Phasing

- **Priorities:** requirements are tagged P0, P1 and P2.
- **Seven business lines from the start:** all seven exist in the data model and the navigation, even where their features ship later.
- **Releases (spec §16):**
  - **R0:** foundation — the Phase 0 skeleton (Linux bundle, installer, self-updater, canary, Android skeleton with pairing and scanning), auth, devices, backups.
  - **R1:** workshop core and the Android mobile workspace.
  - **R2:** parts trade and product scanning in the app.
  - **R3:** vehicle sales and storage.
  - **R4:** automation.
- **Build order and exit criteria:** `docs/agent-workflow.md` §7.
- **Out of scope for v1:** accounting and tax, payroll, VIN decoding and OCR, a client portal, iOS, SaaS billing, offline mode (the app only queues uploads for retry), a Windows server, and internet access to the server.

## Git, CI and releases

- **Branches and PRs:**
  - Trunk-based on `main`. **Never push to `main` directly**; every change goes through a PR.
  - A ruleset on `main` enforces it: a PR, a green `ci-ok`, squash merges only, no force-push. The local pre-push hook in `.githooks/` refuses such a push before it leaves; enable it with `git config core.hooksPath .githooks`.
  - **Commit email:** commits carry the noreply address `261634427+OArus89@users.noreply.github.com`, never a personal one; set it as `user.email`. GitHub writes each squash merge with the account's commit email, which is that address only while the account keeps its email private (GitHub → Settings → Emails). `gh pr merge --author-email` can't override it.
  - Branch names: `<type>/<issue>-<slug>`.
  - PR titles are Conventional Commits, merged with squash. The PR body lists requirement IDs and closes the issue.
  - Merging needs green CI and a reviewer-agent pass with its findings fixed. Then the lead agent squash-merges; the owner may review any PR.
  - **Exception:** a change to a workflow that names the `stable` environment or uses its secrets needs the owner's approval before it merges.
- **Remote:** `git@github-crm:OArus89/CRM.git`. The `github-crm` alias in `~/.ssh/config` uses the repo deploy key `~/.ssh/crm_deploy`.
- **CI (GitHub Actions):**
  - Static checks (including OpenAPI freshness), API compatibility (oasdiff), migrations, web E2E, Android (lint, unit tests, emulator tests) and Linux packaging run on `ubuntu-latest`.
  - The TypeScript test suite also runs on `windows-latest`.
  - The TypeScript tests, the Linux packaging and the update path also run on `ubuntu-24.04-arm`, for linux-arm64 (ADR 0003).
  - Jobs use path filters behind one required aggregate check, `ci-ok`, which also needs the `secrets` job: gitleaks over the whole history.
  - **Never add a self-hosted runner:** a pull request from a fork could run its code on it.
- **Channels:**
  - Every merge to `main` publishes an `X.Y.Z-canary.N` prerelease and a signed `canary.json`.
  - Stable `X.Y.Z` is a rebuild of a canary that the owner tested on the test server, with a signed `stable.json`.
  - **Never start a stable promotion (`promote.yml`, `rollout.yml`) unless the owner says so in the conversation.** The `stable` environment waits for the owner's approval, but agents act through the owner's GitHub account: never approve a deployment there unless the owner says so either.
  - Manifests are assets of the rolling `channel-canary` / `channel-stable` releases. Every server, test and production, reads them through the GitHub API with no token, since the Releases are public (O3).
- **Details:** `docs/release-process.md`.

## Test server

`ladoga-staging` (an ssh alias on the development PC) is the prototype and canary server. It runs Ubuntu 24.04 LTS and is shared with Ladoga's staging environment.
- **Ports:** MotoService runs there as its own systemd service and user, on ports 443 and 8088: the CRM is https://192.168.1.236 and the bootstrap page http://192.168.1.236:8088. Ladoga keeps ports 80, 8080 and 5050.
- **Ladoga's public domain now serves the CRM** in place of Ladoga's site, as the owner decided on 2026-12-31. Only this test server is on the internet; customer servers stay on their LAN.
  - Ladoga's VPS passes that domain through the WireGuard tunnel to port 80 here. There Ladoga's `ladoga-caddy-1` container proxies the VPS's requests to https://192.168.1.236, and redirects every other plain-HTTP request to that address. Ladoga's site containers keep running, with no route to them.
  - The routing is a change to Ladoga's own Caddyfile, `/home/trakx/actions-runner/_work/ladoga/ladoga/deploy/Caddyfile`, which the container reads through a bind mount. A copy is kept in `/home/trakx/Caddyfile.motoservice`, and the site's own version in `/home/trakx/Caddyfile.ladoga-before-motoservice`.
  - Any Ladoga CI run, on any branch, checks the site's version out at that path again. Caddy keeps routing to the CRM until its container restarts, which Ladoga's next deploy or a reboot does: then the site is back.
  - Caddy trusts the workshop CA written into that file: a reinstall that makes a new CA needs the new one there too.
  - The server sees every visitor through that domain at Caddy's address, so they share every limit kept per address: signing in, pairing and the app download.
  - Since #92 anyone on the internet can try passwords there, from a browser that isn't paired: 20 failures per 15 minutes, shared by every such visitor through the domain, in a count apart from the paired devices', which those failures never lock out.
  - Since #93 a database that starts empty holds the owner `admin` / `admin`, and that domain reaches it too. This happens after a reinstall that drops the data (which needs the owner's OK), and in safe mode. After a reinstall, finish the setup at once, from the LAN.
  - The Android app can't use that domain: it pins the workshop CA, and the domain presents a public certificate.
- **Never touch anything else outside MotoService's own user, directories, unit and ports.** Ladoga's services, containers, nginx and firewall rules are off limits. Change that Caddyfile only when the owner asks.
  - **Never stop `ladoga-caddy-1` or give MotoService port 80 or 8080:** that container is the only way from Ladoga's domain to the CRM.
  - To change MotoService's ports, run `install.sh` again with only the flag that changes, such as `--bootstrap-port 8088`: it keeps the other settings.
- **Privileged steps:** agents run them themselves, from Git Bash, through one helper:
  `pwsh -NoProfile -File scripts/dev/test-server-sudo.ps1 '<command>'`
  - Git Bash rewrites an absolute Linux path in an argument (`/tmp/x` becomes `C:/Users/.../Temp/x`), so prefix the call with `MSYS_NO_PATHCONV=1` when the command names one.
  - The owner's sudo password is in Windows Credential Manager on the development PC: a generic entry created with `cmdkey /generic:ladoga-staging /user:trakx /pass`. The helper writes it straight into ssh's stdin for `sudo -k -S`, so it never appears in any output.
  - Never read the password any other way, and never write it to a file, print it or log it.
  - The command runs under `sh` after `exec </dev/null`, so it never sees the password and can't be interactive. Give scripts such as `install.sh` their answers as flags, and copy files over with `scp` first.
  - Use sudo only for MotoService's own unit, user and directories.
- **Network:**
  - ufw is off on that host, so MotoService needs no firewall rules.
  - The host has a WireGuard interface to Ladoga's VPS. So MotoService must listen on its LAN address only, where Caddy reaches it: `install.sh --listen 192.168.1.236` (architecture §6).
- **Data:** synthetic only (spec §20). Through Ladoga's domain, the CRM there is on the internet.

## Testing

**Required test types:**
- unit, integration and web E2E;
- permission matrix (replaces the spec's RLS tests);
- migration upgrade from every released schema;
- backup/restore;
- install, update and rollback (Linux);
- Android unit, UI and instrumented tests, including ML Kit decoding on image fixtures and CA pinning;
- API compatibility (oasdiff, plus the previous stable app against the new server).

**Spec §15 critical cases** — each one needs a test:
1. Without the finance permission, finance data can't be read through the UI or the API.
2. Another workshop's data is never visible.
3. A work order can't be created with another client's vehicle.
4. Insufficient stock blocks a sale from posting.
5. A retried request never double-posts a write-off or a payment.
6. Archiving a client keeps its order history.
7. A vehicle unit can't be sold twice.
8. Storage capacity can't be exceeded on overlapping dates.
9. A return creates correcting entries and leaves the original sale intact.
10. A private file can't be reached through a guessed URL.
11. A network error never shows as a successful save.
12. A backup restores and passes an integrity check.

**Added for this edition:**
- An unpaired device is rejected by every route.
- Concurrent edits produce a CONFLICT and never a silent overwrite.
- A broken update bundle rolls back automatically.
- The app refuses a server whose certificate doesn't chain to the pinned CA.

Real-device checks (phone cameras including a budget model, PC browsers, fresh installs, app updates from the server) are manual and run before every stable promotion (`docs/release-process.md` §7).
