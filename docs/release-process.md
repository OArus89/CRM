# Release process: Git, CI, canary and stable updates

Repository: <https://github.com/OArus89/CRM> (public, under AGPL-3.0-only). It hosts the source, the CI, and the GitHub Releases that carry release bundles and signed channel manifests. The update mechanism and the feeds are described in [architecture.md](architecture.md) §8.

## 1. Git workflow

- **Trunk-based:** `main` is always releasable. Changes arrive only through PRs with a linear history, and nobody force-pushes.
  - A repository ruleset on `main` enforces it, and no one may bypass it: a PR is required, `ci-ok` must pass, merges are squash-only, and force-pushes and deleting `main` are blocked.
  - No approving review is required. Agents act through the owner's account, which can't approve its own PRs; the reviewer-agent pass takes that place.
  - The local pre-push hook in `.githooks/` refuses a direct push to `main` before it leaves (`git config core.hooksPath .githooks`).
- **One monorepo:** the server, the web client and the Android app live in the same repository, under the same rules.
- **One branch per issue:** `<type>/<issue>-<slug>`, for example `feat/42-work-order-status-history`.
- **PR titles** follow Conventional Commits: `feat:`, `fix:`, `perf:`, `refactor:`, `test:`, `docs:`, `chore:`, with `!` marking a breaking change. PRs are squash-merged, so the PR title becomes the commit message, which drives the version bump and the changelog.
- **PR body:** lists the requirement IDs it implements (`Implements WO-001, WO-004`) and closes its issue.
- **Merge requirements:** green CI, and a reviewer-agent pass with its findings fixed. The lead agent then squash-merges (owner decision, 2026-12-29).
- **Access:**
  - The development PC pushes over SSH with a repository deploy key: host alias `github-crm` in `~/.ssh/config`, remote `git@github-crm:OArus89/CRM.git`.
  - CI uses the built-in `GITHUB_TOKEN`.
- **The repository is public** (owner decision, 2026-12-30), and so is its history:
  - Never commit secrets, signing keys, tokens, real customer data or real workshop data. A pushed commit can't be taken back: treat a secret that reached GitHub as leaked, and replace it.
  - Test data and fixtures are synthetic.
  - Commits carry the account's noreply address, never a personal one: `user.email` is `261634427+OArus89@users.noreply.github.com`. GitHub writes each squash merge with the account's commit email, which is that address only while the account keeps its email private (Settings → Emails → Keep my email addresses private).
  - **Guards:** the `secrets` CI job scans the whole history with gitleaks; GitHub secret scanning with push protection refuses a push that holds a known kind of token; vulnerabilities are reported privately (`SECURITY.md`).
  - **Pull requests from forks:** their CI runs with a read-only `GITHUB_TOKEN` and no secrets, and only once the owner approves the run. `canary.yml` acts only on CI runs of pushes to this repository.

## 2. CI: `ci.yml` (every PR and every push to `main`)

| Job | Runner | Checks |
|---|---|---|
| static | ubuntu-latest | lint, format, typecheck, the code-language check; `openapi.json` and the generated clients are up to date |
| api-compat | ubuntu-latest | only when `openapi.json` changes: oasdiff, pinned and checksum-verified, finds no breaking change to `/api/v1` against what any earlier release shipped, canary or stable, nor against the commit it follows (a PR's base, or `main` before a push) |
| secrets | ubuntu-latest | gitleaks, pinned and checksum-verified, over the whole history: every branch and tag |
| test | ubuntu-latest, ubuntu-24.04-arm **and** windows-latest | Vitest: domain, use cases against real SQLite files, permission matrix, route permission declarations, optimistic-concurrency conflicts, launcher and updater logic. Windows runs because development happens on Windows, and arm64 for linux-arm64 builds (ADR 0003) |
| migrations | ubuntu-latest | only when the schema or its migrations change: drizzle-kit generates nothing new, so the migrations match `schema.ts`; the migrations each release tag shipped are unchanged; every released schema, and every database in `test-fixtures/db/`, upgrades to the latest one and passes its integrity checks (`pnpm check:migrations`). Later: a backup → restore round trip |
| e2e | ubuntu-latest | Playwright (Chromium): the web client against a built server, at 1366 px and 360 px |
| android | ubuntu-latest | Gradle: ktlint, detekt, Android Lint (`HardcodedText` as an error), unit tests (among them pairing and pinning against MockWebServer), the debug APK |
| android-device | ubuntu-latest | On emulators with API 26, the oldest the app supports, and 35: Compose UI tests, ML Kit decoding on the fixture images in `test-fixtures/`, and the pinning tests on Android's own certificate validation (the app rejects a server with a different CA). It fails when the emulator ran no tests, which Gradle passes. Later: pairing and API smoke tests against a server started in the job |
| package | ubuntu-latest (linux-x64) **and** ubuntu-24.04-arm (linux-arm64) | shellcheck, on x64; build two release tarballs for the runner's platform (without the APK, which only `canary.yml` signs); on the runner's real systemd, run `install.sh` as the image build does (`--no-start`, with libatomic1 removed first), then for a first start with an HTTPS smoke test, an upgrade (the feed token kept in the data folder, readable by the service alone), refusing a feed token left in `/etc/motoservice` by an unpublished build, refusing an older release, a repair of a damaged version folder, new network settings (a port in use is refused; one the server can't bind is taken back without blaming the release), a release whose launcher fails or whose unit systemd rejects (undone, with what it replaced back), an upgrade that died partway (finished by the next install), a release that never gets ready (rolled back), a release that becomes current and then stops, and an upgrade stopped after its version became current (both kept, then taken back with `--downgrade`); then a clean stop |
| update-path | ubuntu-latest (linux-x64) **and** ubuntu-24.04-arm (linux-arm64) | only when the updater, the launcher or the packaging change: on a fresh systemd, a release follows a local canary feed (`packaging/mock-feed.ts`) and updates itself to the next one; then it takes a release that never gets ready, goes back, and leaves it alone (`packaging/linux/test-update.sh`). The job's builds trust a key made for the run instead of `canary-1`: the real key never reaches PR CI, where the branch's code runs before review |

**Required checks:**
- One aggregate job, `ci-ok`, is the only required check for merging.
- It fails if any job it depends on failed, and treats path-skipped jobs as passed. Without it, a skipped required job would block the merge forever.

**Keeping CI quick.** GitHub-hosted runners cost nothing for a public repository, so what CI must save is waiting time:
- **Path filters:**
  - the android job runs only when `apps/android/`, `packages/contracts/` or the workflows change;
  - the e2e and package jobs run only when server or web code changes;
  - the windows test job runs only when TypeScript changes.
- **Cancel and cache:** `concurrency` with `cancel-in-progress` on PR workflows, plus dependency and Gradle caches.
- **Heavy checks once:** update path, rollback and app compatibility run once per merge (canary pipeline), not on every PR push. On a PR, the update-path job runs only when what the self-update depends on changes.

**If hosted jobs stop starting,** check Settings → Billing first. A billing problem blocked them for this account in October 2026; they ran again by December 2026.

**No self-hosted runners,** not even on the test host: the repository is public, and a pull request from a fork could run its own code on one.

## 3. Channels

| Channel | Audience | Versions | Published |
|---|---|---|---|
| canary | the test server on `ladoga-staging` and test phones; later, a pilot workshop that opts in | `X.Y.Z-canary.N` as a GitHub prerelease + `canary.json` | automatically after every merge to `main` |
| stable | every customer server (the default) | `X.Y.Z` as a GitHub release + `stable.json` | when the owner promotes a canary |

- **Who sets the channel:** the channel is set on the server (Settings → Обновления, owner only).
- **Clients follow the server:** the web UI and the APK of the same release ship inside the server bundle, so browsers and phones have no channel of their own.
- **Canary servers also get stable releases,** because `X.Y.Z` is newer than `X.Y.Z-canary.N` in SemVer.
- **Leaving canary never downgrades:** the server waits for the next stable version newer than the one installed.

**Test server: `ladoga-staging`**
- An Ubuntu 24.04 LTS machine in the developer's LAN (4 cores, 15 GB RAM, KVM) that also hosts Ladoga's staging environment.
- MotoService runs there as its own systemd service, under its own user, on ports 443 (the CRM) and 8088 (the bootstrap page). Ports 80, 8080 and 5050 belong to Ladoga. Its Caddy on port 80 receives Ladoga's public domain from its VPS and, since 2026-12-31, passes it to the CRM in place of Ladoga's site; customer servers stay on their LAN (CLAUDE.md, Test server).
- It follows the canary channel through the `github` feed, with no token, and checks every 15 minutes (`"updateCheckMinutes": 15` in `/etc/motoservice/config.json`; the default is 240).
- Synthetic data only (spec §20).
- **Never touch anything outside MotoService's own user, directories, unit and ports.** Ladoga's services, containers, nginx and firewall rules are off limits; its Caddyfile changes only when the owner asks.
- **Privileged steps** (`sudo ./install.sh`, the `motoservice` unit) are run by agents themselves.
  - The owner's sudo password is kept in Windows Credential Manager on the development PC (target `ladoga-staging`).
  - `scripts/dev/test-server-sudo.ps1 '<command>'` writes it straight into ssh's stdin for `sudo -k -S`, and runs the command after `exec </dev/null`, so the command never sees it. The password is never written to a file, printed or logged.
  - So `install.sh` must run without prompts: every answer can be given as a flag.
- **Network:**
  - ufw is off on that host.
  - The host also has a WireGuard interface to Ladoga's VPS. So MotoService is installed with `--listen 192.168.1.236` and listens on the LAN address only (architecture §6).

## 4. Artifacts, versions and signing

**Per release, in GitHub Releases:**

| Artifact | Use |
|---|---|
| `motoservice-<version>-linux-x64.tar.gz` | first install (`install.sh` inside) and update bundle |
| `motoservice-<version>-linux-arm64.tar.gz` | once releases ship arm64 (O6, #107): it builds and passes CI already (ADR 0003) |
| `motoservice-app-<version>.apk` | internal testing; customers get the same APK from their own server's bootstrap page |
| `<tarball>.sha256` | the tarball's checksum |

**Channel manifests:**
- Each is an asset of a rolling release: `canary.json` on the `channel-canary` release, `stable.json` on `channel-stable`. Only the release workflows update them, under one shared `concurrency` group.
- Every server reads them through the `github` feed, with no token: the test server on canary, production images on stable (O3).
- **Contents:**
  - the version and minimum version for a direct upgrade;
  - `issuedAt`, when it was signed, so that servers refuse a stale copy (architecture §8);
  - per-platform (`linux-x64`) URLs, sizes and SHA-256;
  - `rolloutPercent` and `paused`;
  - the Russian «Что нового» text;
  - Ed25519 signatures, in an envelope around the signed text (architecture §8, Server).

**Android versionCode**
- It is derived from SemVer: `major·10⁷ + minor·10⁵ + patch·10³ + (canary ? N : 999)`, with N ≤ 998. N therefore counts the canaries of one version, never runs of a workflow (§5).
- The build fails on any other version string, so a malformed version can never ship with a low code.
- Canary builds of `X.Y.Z` therefore sort before `X.Y.Z`, and codes always increase.

**Keys and tokens** (never in the repository; the signing keys are GitHub Actions secrets)

| Key | Used by | Protection |
|---|---|---|
| canary manifest key | `canary.yml` | signs only `canary.json`. The secret `CANARY_MANIFEST_KEY`; servers know its public half as `canary-1` |
| stable manifest key | `promote.yml`, `rollout.yml` | a secret of the `stable` environment, which only `main` can use (a deployment branch policy), so a workflow on a PR branch can't read it. Only these two workflows name that environment, and a change to that needs the owner's approval. The environment also waits for the owner's approval (§5). It is made with `promote.yml`; until then, servers trust no `stable.json` |
| feed token | no server now | optional: a read-only token in `/var/lib/motoservice/feed-token` (mode 0600). The public Releases need none; a token raises GitHub's hourly request limit, or reads a private repository (architecture §8, Feeds) |
| APK signing keystore | `canary.yml`, `promote.yml` | one key for every channel, made on 2027-01-01: RSA 4096 in a PKCS12 keystore, alias `motoservice`, valid until 2126. The secret `ANDROID_KEYSTORE` holds the keystore in base64, `ANDROID_KEYSTORE_PASSWORD` its password, which is also the key's. Its certificate's SHA-256 is in `packaging/app-signing.json`, and a release refuses an APK signed any other way. A copy is on the development PC, in `D:\secrets\motoservice-apk\`, and the owner keeps another offline: if the key is lost, every phone must uninstall and reinstall the app |

- **Verification:** servers refuse a manifest that doesn't verify against the public keys built into them.
- **Other hosts later:** because manifests are signed, the same files could also be served from our own HTTPS host without weakening security (architecture §18).

## 5. Pipelines

### `canary.yml`: on push to `main`, after `ci.yml` passes

It starts when `ci.yml` has passed on a push to `main` (`workflow_run`), in the `release` concurrency group that the release workflows share.

0. **Which commit, once:** a run releases the newest commit on `main` whose CI passed, usually the one it was started for. GitHub keeps only the newest run waiting in the group, so a run that replaced a newer merge's releases that merge too. A commit that a release tag already contains is not released again. A re-run of an older CI run, or an older merge whose CI finished after a newer one's, would otherwise put older code out under a newer version, and servers would take it.
   - **Finishing a stopped run:** if the commit's own canary is the newest release but `canary.json` doesn't name it, the run that made it stopped partway. A re-run then builds and tests that version again, uploads the build to the existing release and publishes `canary.json`. Only a missing `channel-canary` release or `canary.json` counts as not named: any other error reading it stops the run.
   - **A draft left behind:** `gh release create` uploads to a draft and publishes it last, so a run that stopped during the upload leaves a draft with no tag, which no one could see. The next run computes the same version, deletes that draft and creates the release again.
   - **Re-runs:** this check is a step of the job that releases, right after the checkout, not a job of its own. "Re-run failed jobs" would otherwise keep the first attempt's decision (#137). So every attempt decides afresh, from `main`, the CI runs that passed, the tags and `canary.json` as they are then: a re-run, of the failed jobs or of all of them, does what a new run would. The steps after the check run only when it says to release, for a new version or to finish one; on a skip, the job ends there.
   - **Runs from before this:** a re-run keeps its run's workflow file, so a run started before the check joined the release job still keeps its first decision on "Re-run failed jobs": re-run all its jobs instead.
1. **Version:** `packaging/next-version.ts` computes the next SemVer from the Conventional Commits since the last stable tag, plus `-canary.N`.
   - Before the first stable release, the base is 0.0.0. While the major version is 0, a breaking change bumps the minor version.
   - N is one more than the highest existing `vX.Y.Z-canary.*` tag of that version, starting at 1. A workflow run number never resets, so it can't be used.
   - The version code allows N ≤ 998 (§4). If a version ever reaches that, the workflow fails and asks for a stable release first.
2. **Build:**
   - **The app:** `assembleRelease` of this version, unsigned, with no Gradle or Kotlin daemon. A step of its own then signs it in place with `apksigner` and the release key (§4), whose keystore it writes from the secrets and deletes. So Gradle never sees the key, no build process is still running while it exists, and no later step can reach it. `zipalign` checks the signed APK's alignment. `apksigner` then checks that every certificate it reports, in whatever format its version prints them, is the one in `packaging/app-signing.json`: a phone installs an update only with the key of the app it has.
   - **The bundle:** the web client and the server, assembled with the APK (`MOTOSERVICE_APK_DIR`) into the server bundle and tarball.
3. **Update-path test** (`packaging/linux/test-update.sh`, on the runner's systemd):
   - Install the latest stable release, following the canary channel. Before the first stable release, the latest canary is installed; before any release, this commit built as 0.0.0-dev. Only releases that hold a linux-x64 tarball count, and never the one being made. They are found among the repository's tags, so no list limit can hide a stable release behind newer canaries.
   - Point it at a local feed (`packaging/mock-feed.ts`) that serves this build with a manifest signed with the canary key (`packaging/linux/make-feed.sh`), and let it update itself.
   - Verify that the server reached readiness, reports the new version and has its database.
   - **Rollback test:** feed it a release that never gets ready. Verify that the launcher returns to the new version and marks the broken one failed, and that the updater then leaves it alone. That a broken release's changes to the database are undone is checked by the launcher bundle test (`packaging/bundle.test.ts`), with real server bundles.
4. **App compatibility test** (with the app, #7): the previous stable APK on an emulator passes the API smoke suite against the new server, so phones that haven't updated keep working.
5. **Publish:** a GitHub prerelease `vX.Y.Z-canary.N` with generated notes, holding the tarball, its `.sha256` and the APK. Then `apps/server/src/updates/sign-manifest.ts` signs `canary.json`, naming the tarball by its address in the GitHub API, and `packaging/publish-manifest.ts` puts it in place of the one on the `channel-canary` release. It uploads the new manifest as `canary.json.next`; only once that is whole does it rename the old one `canary.json.prev` and the new one `canary.json`, then remove the old one. So a failed upload leaves the channel as it was, and between the two renames a server finds no manifest for a moment and checks again later. If the new one can't take the name, the old one gets it back, and a run that stopped between the renames is mended by the next, which gives `canary.json.prev` its name back first. Each call is retried on a server error, a timeout, a rate limit or no answer, for longer while the channel may have no manifest, and each try reads the release afresh, so a try whose answer was lost isn't done twice (#124). A run that fails after the old manifest stepped aside says how to mend the release if it couldn't: rename `canary.json.prev` back to `canary.json`, or run the workflow again. A run that was cancelled or ran out of time says nothing, and the next run mends the release first. The signer refuses a key the servers don't trust for the channel.

### `promote.yml`: run by hand, gated by the owner

It is triggered by hand (`workflow_dispatch`) in the `stable` environment. Input: a canary version the owner tested on the test server.

**The gate:** only the owner starts it, from the Actions tab, or an agent the owner told to in the conversation. The `stable` environment then waits for the owner's approval, under Review deployments. Agents act through the owner's account, so they could approve it too: an agent approves only a run the owner told it to start.

1. **Checks:**
   - the canary has soaked for at least 3 days on the test server and phones (the owner may shorten this for a hotfix);
   - no open issue is labelled `release-blocker`;
   - CI is green on that commit;
   - the manual checklist (§7) is recorded as passed.
2. **Rebuild:** tag `vX.Y.Z` on the same commit and rebuild with the stable version. Canary artifacts can't simply be relabelled, because the version is embedded in them.
3. **Publish:**
   - the release, with the English changelog;
   - `stable.json` on `channel-stable`, with the Russian «Что нового». Production servers see it at their next check, within 4 hours.
4. **Staged rollout:**
   - With several customers, a stable release starts at a lower `rolloutPercent`, and `rollout.yml` raises it, for example 20 → 50 → 100 over a few days.
   - While there are only a handful of installs, percentages are too coarse, so 100% with close watching is fine.

### `rollout.yml`: run by hand, in the `stable` environment

- Changes `rolloutPercent`, or sets `paused: true` to stop a rollout.
- Problems are fixed forward with `X.Y.(Z+1)`. A published release is never silently replaced.

## 6. Update behaviour in the field

### Server

1. **Checking:** 30 seconds after start, then every 4 hours; the bundle downloads in the background.
2. **Installing:**
   - It never restarts mid-work. The owner chooses to install now, or at a set time (default 22:00).
   - Connected clients get a warning 5 minutes before the restart.
   - **Until the owner can choose (#24):** a canary server restarts into an update at once, and a stable server installs it at its next restart.
3. **Start-up of the new version:**
   - It makes a pre-migration backup.
   - It migrates in one transaction, then runs the integrity checks and reports readiness.
   - If the new version never gets ready, the launcher rolls back automatically, and the previous version puts back the database as the new one found it (architecture §8).
4. **Schema guard:** an older server never opens a newer database.

### Clients

- **Web:** browsers reload the UI at the next safe moment, never while a form has unsaved input.
- **Android app:**
  - The app offers the update from the server: «Доступно обновление».
  - It blocks work only below the server's `minAppVersionCode`.
  - The phones need no internet access.

### Feedback

- **No telemetry by default.**
- **Problem reports:**
  - «Сообщить о проблеме» in the web UI and in the app collects a diagnostics zip on the server: logs, versions and settings, with no database and no personal data. The owner downloads it from the UI.
  - Customers send the zip to the vendor, who files the GitHub issue without attaching it, since issues are public. Diagnostics never contain personal data anyway.
- **Crash reports:** an opt-in option may come later, after a privacy review.

## 7. Manual checklist (before every stable promotion)

Run against the canary test server and phones. CI can't cover real phones, real cameras or the Windows desktop experience.

1. **Fresh install:** `install.sh` on a clean Ubuntu LTS virtual machine (for example a KVM guest on the test host, never the shared host itself), and the production image. `install.sh` prints the first sign-in, `admin` / `admin` (so does the journal of the production image). Signed in with it, the browser asks for nothing but the setup: the workshop, the owner's name and login, and a new password. Then the CRM opens; `admin` / `admin` no longer signs in, and the new password does. CI's `package` job checks the same through the API.
2. **PC** (Chrome and Edge on Windows): bootstrap page, CA import, a second PC that pairs by signing in (the CA fingerprint on the bootstrap page matches the one in Settings → О программе on the first PC; the second PC shows in Settings → Устройства under its browser and system), revoking it there (it drops to the sign-in screen, and signing in pairs it anew), installing the PWA, printing a work order and labels, a USB barcode scanner.
3. **Phone:**
   - Open the QR code from Settings → Устройства → «Подключить телефон» with the phone's camera app: it opens the bootstrap page, with the APK. Install the APK, and pair it with the same QR code, under the name it suggests.
   - Sign in and out, and sign in with a wrong password.
   - Sign in with a PIN and with a fingerprint, once they exist.
   - Revoking the phone in Settings → Устройства locks it out: back in the app, it says that it was disconnected, and holds no server.
4. **Scanning on at least two real phones, one of them a budget model:**
   - product barcodes on real packaging, printed workshop QR labels, VIN stickers;
   - low light with the torch;
   - scanning feels instant.
5. **Weak Wi-Fi:** queued photo uploads finish after the connection returns, with no duplicates. A Wi-Fi drop during a save gives no false success.
6. **Server update:**
   - The app offers its update and installs it from the server, and the web UI reloads.
   - A phone that hasn't updated keeps working until it does.
7. **Address change:** after the server's address changes, the app finds it again (DNS-SD) or re-pairs by QR.
8. **Licence notices:** the release carries the licence texts of the third-party code it bundles. The bundle has `server/THIRD-PARTY-NOTICES.txt`, the web client's Settings → О программе opens its own, and the app's «О программе» shows its own.
   - **Server and web:** the build fails on a package without a licence text, and on code that reaches the web client unseen by its notices, such as a worker or a script in `public/` (`packaging/notices.ts`).
   - **App:** the build fails on a library whose licence it doesn't know, on one under MIT or BSD without its own copy of the text, and on a text supplied for none of the release build's libraries (`apps/android/licences/README.md`).
   - A text that `packaging/licences/` or `apps/android/licences/` supplies holds for one version of its package only.

Record the result on the release issue.

## 8. Migrations

- **Forward-only.** Destructive changes (dropping or renaming a column) are split into expand → migrate → contract across at least two stable releases.
- **Read by older versions:** going back by hand reads the newer database it replaces: which devices are paired, which are revoked (`devices`), and which users are active (`users.status`, where any value but `active` takes access away). From the release with staff accounts (#87), also each user's `login`, `password_hash` and `must_change_password`, and their permission sets (`user_permission_sets`, `permission_sets`, `permission_set_permissions`). A migration keeps those readable by the versions it can go back to (ADR 0002).
- **Shipped migrations are frozen:** a migration shipped in any canary or stable release is never edited. CI compares the migration files with what every release tag shipped, and the canary waits for CI on `main`.
- **Upgrades:** CI upgrades the schema of every release, rebuilt from its tag, to the latest one. Those databases are empty.
- **Upgrade fixtures:** each stable release adds `test-fixtures/db/<version>.sqlite`, generated by a script from synthetic seed data, and CI upgrades those too, with their data.

## 9. Versioning and release notes

- **Versions:**
  - SemVer for the server, which also versions the web UI and the app.
  - The schema version is how many migrations the database holds (`schema_migrations`).
  - «О программе» shows the app version and the schema version.
- **Changelog:** `CHANGELOG.md`, in English, generated from Conventional Commits.
- **«Что нового»:**
  - The in-app notes are written in Russian at promotion time, from the changelog.
  - They are user-facing UI content, so the English-only documentation rule doesn't apply to them.
