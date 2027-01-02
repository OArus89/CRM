# Architecture: MotoService CRM, self-hosted edition

**Status:** proposed, 2026-12-29.
**Scope:** the first edition. A headless server on a Linux machine in the workshop holds all the data.
- Windows PCs use the full CRM in a browser.
- Staff phones use a native Android app for the mobile workspace, including camera scanning.

**Relation to the spec:** this replaces the cloud stack proposed in spec §8 (Supabase, Vercel). The business requirements in the [spec](spec/README.md) still apply unless §17 lists a deviation. Its frozen Russian original, [spec/source/motoservice-prd-technical-spec-v1.md](spec/source/motoservice-prd-technical-spec-v1.md), wins if the two ever disagree.

Related: [release-process.md](release-process.md) (Git, CI, canary and stable updates) and [agent-workflow.md](agent-workflow.md) (how agents build the product).

## 1. Goals

- A self-hosted client-server system on the workshop's local network. There is no cloud backend: the data lives on the server, and nothing is reachable from the internet.
- **Server:**
  - One headless service per workshop, on a Linux machine (x64, systemd).
  - The typical hardware is a small always-on mini PC running our prepared Ubuntu Server image (O11).
- **Clients:**
  - **Windows PCs:** Chrome or Edge, installable as an app (PWA), with USB barcode scanners. They run the full CRM.
  - **Android phones:** the native MotoService app for the mobile workspace: work orders, photos, and camera scanning of barcodes, workshop QR labels and VIN labels (§14).
- The UI is in Russian. Code, identifiers, comments, commit messages and all project documentation are in English.
- **Several customer workshops:** each one runs its own server with its own data. Every server updates itself from this repository's GitHub Releases (§8, O3).
- **Source and releases:**
  - The source lives in the public repository `github.com/OArus89/CRM`, under AGPL-3.0-only, and CI tests every change.
  - The server updates itself through a canary channel and a stable channel.
  - The server carries the web UI and the Android app built from the same release, so every client follows the server's version without needing internet access.

## 2. Platform decisions

### 2.1 Server OS: Linux only in the first edition

**Feasibility.**
- The application code is portable: Node.js, Fastify, Drizzle and SQLite (through better-sqlite3, which has prebuilt binaries for every target), and the SQLite file format is identical across OSes.
- Only packaging and lifecycle are OS-specific: service manager, installer, directories, firewall, and how files are replaced during an update.

**Why Linux only:**
- **Cost of Windows as well:**
  - a second installer (Inno Setup);
  - service integration (a WinSW wrapper, service accounts, ACLs);
  - Windows-specific update handling (running files are locked);
  - twice the install and update testing in CI.
- **Better fit for a server:** it has to run around the clock. Linux has no forced update reboots and no sleep, supervises the service with systemd, and runs on cheap dedicated hardware.
- **Smaller scope:** one packaging target roughly halves the installer, updater and CI work.

**What Windows keeps:**
- It is the main **client** platform (the browser on PCs).
- It is the **development** platform. The server must run on Windows in development, so CI runs the TypeScript test suite on Windows too, and that keeps the code portable.

**Deferred, not designed out:** a Windows server package (installer, service wrapper, Windows paths in the host layer) can be added later if customers need it (§18).

### 2.2 Mobile client: native Android app

| Option | Verdict |
|---|---|
| PWA in Chrome (earlier draft) | **Camera needs a trusted HTTPS origin.** Each phone would have to install the workshop CA in Android settings: several screens, security warnings, a mandatory screen lock. Browser camera control (focus, torch, resolution) is limited and varies by device. There is no reliable background upload queue |
| Capacitor wrapper around the web UI | Native scanning through plugins, but the WebView must trust a CA that each workshop generates at runtime. That is possible only with workarounds: overriding WebView SSL errors, or a custom native HTTP bridge plus a locally bundled UI and a live-update mechanism. Two runtimes to debug |
| **Native Kotlin app** | **Chosen.** See below |

**Why the native app:**
- **Scanning:** CameraX + ML Kit is fast, handles poor light with the torch, and with the bundled model needs no Google Play Services.
- **TLS without settings:**
  - OkHttp trusts only the pinned workshop CA, received by scanning a pairing QR code.
  - Nothing is installed in Android settings.
- **Uploads:** WorkManager gives a robust upload queue (§13).
- **Discovery:** DNS-SD finds the server again if its address changes.

**Cost:**
- The mobile screens are written in Kotlin/Compose and aren't shared with the web.
- A language-neutral API contract is needed (D9).

This is accepted because the app covers a focused mobile workspace, not the whole CRM. Spec §1.3 excluded native apps from v1; the owner changed that on 2026-12-29 (§17).

## 3. Topology

```
                           Workshop LAN (staff Wi-Fi / Ethernet)
┌─────────────── Server: Linux machine (mini PC / appliance) ───────────────┐
│ MotoService Server — headless Node.js service under systemd                │
│   REST API (/api/v1) + web UI + SQLite + attachments + backups             │
│   self-updater; carries the Android APK of the same release                │
│   https://<lan-ip>:<port> (workshop CA)    http://<lan-ip>:<boot> bootstrap│
└────────────────────────────────────────────────────────────────────────────┘
          ▲ HTTPS                                       ▲ HTTPS, pinned CA
┌─────────┴─────────────────┐              ┌────────────┴─────────────────────┐
│ Windows PC                │              │ Android phone                    │
│ Chrome / Edge (PWA)       │              │ MotoService app (Kotlin)         │
│ full CRM, USB scanner,    │              │ mobile workspace, ML Kit camera  │
│ printing                  │              │ scanning, photos                 │
└───────────────────────────┘              └──────────────────────────────────┘
```

**The server is the single source of versions.** It serves the web UI and hosts the APK built from the same release.
- Browsers reload after a server update.
- Phones are prompted to update the app from the server.

## 4. Stack

| Layer | Choice |
|---|---|
| Server runtime | Node.js LTS, bundled with the server (the host needs no Node install) |
| API | REST under `/api/v1` on Fastify; zod schemas → OpenAPI 3 (`fastify-type-provider-zod`, `@fastify/swagger`); server-sent events for change notifications |
| Database | SQLite in WAL mode through better-sqlite3 (ADR 0001 kept it over the built-in `node:sqlite`); Drizzle ORM; SQL migrations committed to the repo |
| Web client | React, Vite, TanStack Router + Query, `openapi-fetch` with types generated by `openapi-typescript`, shadcn/ui (Radix + Tailwind), React Hook Form + zod, TanStack Table; PWA |
| Android app | Kotlin, Jetpack Compose, CameraX + ML Kit Barcode Scanning (bundled model), OkHttp (pinned workshop CA, SSE), a client generated from OpenAPI (kotlinx.serialization), Room, WorkManager, Android Keystore |
| Scanning | phones: CameraX + ML Kit in the app; PCs: keyboard-wedge USB/Bluetooth scanners |
| Printing, PDF, labels | Print-optimized HTML pages with CSS `@page` sizes, printed through the browser on PCs (its dialog also saves to PDF) |
| TLS | A name-constrained certificate authority generated by the server for each workshop |
| Server packaging | tar.gz with `install.sh`, a systemd unit and the launcher; a Docker image later (O9) |
| Updates | Our own self-updater: signed channel manifests + bundles, read anonymously from this repository's public GitHub Releases (O3); the APK ships inside the server bundle |
| Logging | pino → stdout → journald |
| Monorepo | pnpm workspaces (TypeScript) + a Gradle project in `apps/android` |
| Quality | ESLint + Prettier, Vitest, Playwright; ktlint, detekt, Android Lint, JUnit, Compose UI tests; oasdiff for API compatibility |
| CI/CD | GitHub Actions: ubuntu-latest for everything, windows-latest for the TypeScript test suite, an Android emulator on ubuntu |

## 5. Key decisions

Record any later decision in `docs/adr/NNNN-title.md`.

**D1. A headless Node.js server on Linux.**
- The code is portable, and OS-specific code lives only in `apps/server/src/host/` and `packaging/` (§2.1).

**D2. Two clients: the browser on PCs, and a native Android app on phones** (§2.2).
- PCs get the full CRM, with nothing to install except the workshop CA.
- Phones get the scanning-heavy mobile workspace.
- Rejected:
  - PWA camera scanning;
  - a Capacitor wrapper;
  - an Electron client on PCs (adds an artifact and an updater for little gain).

**D3. SQLite, not PostgreSQL.**
- It is a single file, with no database service to install or administer.
- It has an online backup API and transactional DDL. With one writer process, it is ample for 2–5 staff plus their phones.
- Rejected:
  - a bundled PostgreSQL (more to administer on a small box);
  - PGlite (too young for financial records).
- Consequence: there is no RLS. §10 explains what replaces it.

**D4. Exact integers for money and quantities.**
- Money is stored as INTEGER minor units (kopecks). Quantities are INTEGER thousandths.
- This meets spec §7 ("numeric/decimal, not float").

**D5. The spec §11 operations are synchronous use cases, each running in one transaction.**
- better-sqlite3 is synchronous, and the single server process is the only writer.
- Every posting is therefore atomic and serialized, even when several clients act at once.

**D6. Our own self-updater with release channels.**
- The web UI and the APK ship inside the server bundle, so every client matches the server.
- The transport (the feed) is untrusted: every manifest is signed, and every bundle is checked against the manifest. So the same files could later be served from any HTTPS host as well (§8, §18).
- Rejected:
  - an apt repository (per-distro packaging work);
  - Docker only (not every box runs Docker; image tags come later, O9);
  - an app store as the only channel (store review and availability; self-hosted distribution works without internet on phones; stores can be added later, O4).

**D7. HTTPS on the LAN with a workshop-local CA.**
- PCs install the CA once, through the bootstrap page.
- The Android app pins the CA during QR pairing, with nothing in Android settings.
- Plain HTTP serves only the bootstrap page.
- Rejected:
  - plain HTTP on the LAN (passwords in clear text on Wi-Fi);
  - click-through certificate warnings (they train staff to ignore warnings);
  - public-domain certificates (need DNS infrastructure we run; possible later, §18).

**D8. Supported platforms:**
- **Server:** Linux x64 with systemd. Ubuntu LTS and Debian stable are tested in CI. linux-arm64 builds, and passes the TypeScript tests, the install test and the update path on arm64 runners (ADR 0003); releases ship it once the owner decides to (O6, #107).
- **PC clients:** Chrome and Edge on Windows 10/11.
- **Phones:** Android 8.0+ (O10).
- The Windows server is deferred (§18).

**D9. REST + OpenAPI is the single API contract.**
- Why:
  - There are two clients in two languages, and both get generated, typed clients.
  - The contract file (`packages/contracts/openapi.json`) is generated from the route schemas and committed, so every API change shows in PR diffs.
  - CI checks it for breaking changes (oasdiff), because phones may lag behind the server.
- Rejected:
  - tRPC (TypeScript-only; Kotlin would call an untyped protocol);
  - a separate mobile API (two transports to secure and test).

## 6. Server process model and installation

```
systemd: motoservice.service
 └─ launcher       tiny, dependency-free, own pinned Node runtime; rarely updated
     reads state.json and pending.json → starts versions/<version>/ with that bundle's Node runtime
     waits for "ready"; after an update, rolls back if the new version never gets ready
     └─ server     Fastify + better-sqlite3
          https://<lan>:<port>        web UI, /api/v1, /app (APK download)
          http://<lan>:<bootstrap>    bootstrap page: CA download, fingerprint, instructions, APK link
          DNS-SD advertisement        _motoservice._tcp, so the app can find the server
          owns the database, attachments, TLS material, backups and the update check
```

- **Version bundles are self-contained.** Each lives in `versions/<version>/`, and the last 2–3 versions are kept. A bundle holds:
  - `node/`: Node's official build, pinned and checked by SHA-256 in `packaging/node-runtime.json`;
  - `server/main.mjs`: the server and its dependencies in one file, built by esbuild with the version built in. Beside it, better-sqlite3's prebuilt binary for the bundle's platform (ADR 0001), and `THIRD-PARTY-NOTICES.txt`, with the licence texts of every package whose code either holds (#44);
  - `migrations/`: the committed migrations, which the server applies at start-up (§8, step 5);
  - `web/`: the built web client, with its own `THIRD-PARTY-NOTICES.txt`, which the server serves and Settings → О программе links to;
  - `app/`: the app of the same release, `motoservice.apk`, with `app.json` (its version name and code, SHA-256 and size). `pnpm bundle` adds it from the Android release build that `MOTOSERVICE_APK_DIR` names, refusing an APK of another version and an unsigned one (no APK Signing Block). The server serves it at `/app/motoservice.apk` and on the bootstrap page at `/motoservice.apk`, public as on GitHub Releases, and reports its code as `latestAppVersionCode`. A bundle without it serves no app, and a broken `app.json` stops the server from starting, so the launcher rolls the update back;
  - `bundle.json`: the version, platform, Node version and commit.
- **The launcher** (`apps/launcher`):
  - **State:** `state.json` names the `current` version, the `previous` one, and the versions that `failed`.
    - `install.sh` writes the first one. After that only the launcher writes it, so no write can undo another.
  - **Pending request:** `pending.json` (`{ "version": … }`) asks for a version to try at the next start. The updater or `install.sh` writes it; the launcher only reads it.
    - A request is spent once its version is current or has failed, so nobody has to remove it.
    - The launcher ignores a request it can't read, and says so.
  - **Start:** it starts a version with that version's own `node/bin/node`, passing `MOTOSERVICE_PROFILE=linux` and the paths. It then waits for the IPC message `motoservice:ready`: 120 s by default, set by `MOTOSERVICE_READY_TIMEOUT_MS`.
  - **Pending version:** it gets three attempts. A version that reports ready only after its time is up still counts as failed.
    - If one gets ready, it becomes current.
    - If none does, the launcher starts the current version in its place, also with three attempts. Only if that one starts is the pending version marked failed, and then it is never tried again automatically.
    - The launcher never touches the database. The current version, as it starts, puts back the database as the pending version found it (§8, step 6).
    - If neither starts, the machine may be at fault, not the release (an address not up yet at boot, a port taken). The launcher exits, and systemd starts it again later with the request still pending.
    - After at least three such runs in a row for the same request, spanning at least half an hour of the machine being up, the pending version is marked failed anyway, so that an update can't keep the server down. systemd restarts the launcher within seconds, so the half hour keeps a slow network at boot from using up the runs. It is measured on the boot clock (Linux's boot ID and uptime), which NTP setting the wall clock right can't move.
    - `state.json` keeps the count, how long the runs have spanned, and which request they are for (when `pending.json` was written). `install.sh` and the updater write a new request for each try, and each starts the count again.
  - **Current version:** never rolled back automatically. When it can't start or it stops, the launcher exits and systemd starts it again.
  - **Restart:** the server exits with code 75 to be started again, for instance into an update it staged.
  - **Launcher gone:** the server stops when the launcher goes away and the IPC channel closes.
- **Ports and address:**
  - By default 8443 (HTTPS) and 8088 (bootstrap HTTP). They are configurable. For a port below 1024, such as 443 and 80, `install.sh` grants the service `CAP_NET_BIND_SERVICE`, and no other capability, in a drop-in (`motoservice.service.d/low-ports.conf`) that it keeps only while such a port is set. The service never runs as root (#70).
    - Change the ports with `install.sh`, which keeps the drop-in in step; a port edited into `config.json` by hand gets no capability.
    - A version from before #70 refuses a port below 1024, and new network settings are tried with the running version first: update the server, then change its ports.
    - Going back to such a version with `--downgrade` needs `--https-port` or `--bootstrap-port` of 1024 or above for each port below 1024, since its `install.sh` refuses the low ports kept in `config.json`. It also leaves the drop-in behind, which it doesn't know: remove it, then `systemctl daemon-reload` and `systemctl restart motoservice`.
  - The server listens on all interfaces by default. The `listen` setting (`--listen` in `install.sh`) restricts the listeners and the DNS-SD advertisement to one LAN address. That is needed on a host with other networks, such as the VPN interface on the test server.
  - `install.sh` refuses ports that are already in use, which matters on a shared host such as the test server.
- **The server never depends on the host's timezone, locale or user session.** The workshop timezone is a setting.

| | Linux |
|---|---|
| Program | `/opt/motoservice/`: `launcher/` and `runtime/`, owned by root so the service can't change what supervises it; `versions/<version>/`, owned by the service so the updater can add and remove versions |
| Data, TLS, backups | `/var/lib/motoservice/` |
| Config | `/etc/motoservice/config.json` |
| Logs | journald (`journalctl -u motoservice`) |
| Runs as | system user `motoservice`, under systemd sandboxing (`ProtectSystem=strict`, `ReadWritePaths` limited to data and `versions/`) |
| Start | at boot, `Restart=always` |
| First install | `sudo ./install.sh` from the tarball: checks the distro, systemd, free ports, and that the machine is of the release's architecture (ADR 0003); installs libatomic1 with apt if it is missing, because the bundled Node.js needs it and a minimal Ubuntu lacks it; creates the user and directories; opens the ports in ufw/firewalld only with `--open-firewall`, and only once the install went through; prints the addresses, and the first sign-in while the setup isn't finished (First run, below). It never prompts: every answer is a flag (`--listen`, `--https-port`, `--bootstrap-port`, `--channel`, `--feed-token-file`), so it runs unattended over ssh. `--listen all` goes back to every interface, for instance when a kept address is gone. `--no-start` enables the unit for the next boot without starting it, for the production image; it is refused where MotoService is already installed, because nothing would be tried first |
| Upgrade by hand | `sudo ./install.sh` from a newer tarball: adds the version, asks the launcher for it in `pending.json`, restarts the service and reports whether the version got ready or was rolled back. Settings from the earlier install are kept unless a flag changes them. New network settings are first tried with the current version and taken back if it can't start with them, so a release is never blamed for them. Then the release's launcher, runtime and unit are tried together with its version. If that fails, or `install.sh` stops partway (a failed command, a signal, a lost ssh session), what the upgrade changed comes back: settings, feed token, launcher, runtime and unit. The request is withdrawn, and the previous version starts again. A version the launcher already made current stays: going back is the owner's call (§8, step 7). The version folder is always copied afresh, which also repairs a damaged one. Before an upgrade changes anything, it keeps what it will replace in `/opt/motoservice/.upgrade/`, so that putting back restores exactly that. An install that dies partway (power loss) leaves the folder, and the next one first finishes from it: kept if the launcher made the new version current, put back otherwise. It refuses a version that failed before, and a release older than the installed one unless `--downgrade` is given, after a warning (§8, step 7) |

**First run** (#93, as the owner decided on 2027-01-01)
1. At its first start, before it listens, the server generates the workshop CA and sets itself up with defaults (`createDefaultSetup`, `packages/api/src/modules/setup/set-up.ts`).
   - **What it makes:** a workshop named «MotoService» in `Europe/Moscow`, with RUB as its currency and its five preset permission sets, and the owner `admin`, whose password is `admin`, with the owner preset. That owner must choose a password of their own before anything else (`users.must_change_password`).
   - Every start does the same, and does nothing on a server that has a workshop.
   - **Where the owner learns it:** `install.sh` prints it after the addresses while the setup isn't finished. So do the journal (`journalctl -u motoservice`) at every start until then, `pnpm dev`, and the CRM's sign-in page on such a server. The owner of a production image, where nobody runs `install.sh`, needs nothing else (§19, O14).
   - **The risk the owner accepted:** until the owner finishes the setup, anyone who reaches a new server can sign in as admin and take it over (§17). So the setup follows the install at once.
2. From a PC, the owner opens the bootstrap page, installs the CA, then opens the CRM over HTTPS and signs in as admin, which pairs the PC as any sign-in does (§7.3).
3. Signed in with the default password, the owner gets nothing but the setup (`apps/web/src/setup/finish-setup.tsx`).
   - **The form:** the workshop's name and timezone, the owner's name and login, and a new password, twice. The timezone defaults to the browser's own, or to UTC where the browser reports one it can't use; the rest, to what the server made. The keyboard starts at the new password.
   - **Nothing else meanwhile:** every other route answers 403 `PASSWORD_CHANGE_REQUIRED`, except the session, signing out and the restore in place of the setup (`servedBeforePasswordChange`, `packages/api/src/platform/access.ts`).
   - **`POST /api/v1/setup/finish`** takes them (`GET /api/v1/setup`, public, says whether the server still waits for it). In one transaction it updates the workshop and the owner, ends the owner's other sessions and revokes every other device, since the default password opened them, and records `setup.finished`, `user.password_changed` and each `device.revoked` in the audit log. A browser that signed in as admin meanwhile then pairs again as it signs in, as any new browser does (§7.3). The session and the device it came with stay, so the CRM opens at once.
   - **When the setup is done:** once some user has chosen a password, which the database alone says (`isSetUp`). Then `admin` / `admin` signs nobody in, since a password has at least 8 characters.
   - **Refusals:** one sent again after a lost answer gets `ALREADY_SET_UP`, and the page then asks the server where it stands, which opens the CRM. One sent while another is being made, or while a backup is being restored in its place, gets `SETUP_IN_PROGRESS`. A login another user has gets `CONFLICT`, shown at its field.
   - The backup destination comes with backups.
   - **In place of the setup**, a server that replaces another restores that one's backup, as the setup offers (§15).
4. **Before #93,** the server made a one-time setup code, which `install.sh` printed, and the first PC set the server up with it through `POST /api/v1/setup`. The owner got a recovery code too (§10).
   - A start removes the code's file such a server left, and `POST /api/v1/setup` answers `ALREADY_SET_UP` to every request its schema accepts.
   - Servers set up then are set up still: migration 0005 gives their users no password to change.

**Production image** (O11)
- It is built with `install.sh --channel stable --no-start` as the last step before capture, with no reboot in between, so the service never runs inside the image.
- Everything unique to one server is created at its first start on the customer's machine: the workshop CA, the database with its default owner, and the install ID (which also picks the rollout bucket, §8). If the image carried them, every workshop would share one CA private key and one rollout bucket.
- `install.sh --no-start` creates only the user, the unit (with its drop-in for a port below 1024, if one is set), the empty directories and the config. Before capture, the build checks that nothing unique to a server exists: no `install-id`, no database, nothing in `tls/`. It also clears the machine ID and the SSH host keys.

**Development:** `pnpm dev` runs the same server on the developer's machine (Windows or Linux), using the development profile of the host layer (data in a local folder, a development CA).

## 7. Network, TLS and pairing

### 7.1 Addressing

- The server should have a stable LAN address. The wizard explains how to reserve one in the router's DHCP settings.
- The server certificate is reissued from the same CA when the address changes.
  - PCs need the new address.
  - The app finds the server again through DNS-SD and accepts it only if it presents the pinned CA. Where the network blocks multicast, the phone re-scans a pairing QR code instead.

### 7.2 Workshop CA

- **Generation:** the CA is generated at first run. Its private key never leaves the server, and it is included in backups so a restore keeps paired devices working.
- **Name constraints:**
  - The CA is limited to private IP ranges, `localhost` and `.local` names, so a leaked CA key can't impersonate public websites in PC browsers.
  - The Phase 0 spike verifies that Chrome and Edge on Windows enforce this.
  - The app needs no such guarantee, because it pins the CA and talks only to the server.

### 7.3 Pairing a PC

A PC pairs by signing in, with no code (#92, as the owner decided on 2027-01-01).

1. **The PC** opens the bootstrap page and downloads the CA. Its user checks the fingerprint the page shows against the one in Settings → О программе on a PC already paired (`GET /api/v1/meta`, over the trusted HTTPS origin), since the page is plain HTTP and its certificate could be swapped.
   - A helper imports it into the current user's trusted roots, with no admin needed.
2. **The PC** opens the HTTPS address, and its user signs in with their login and password (AUTH-001). The sign-in pairs it.
   - **Who pairs:** a browser whose cookie names no paired device, or names a revoked one.
   - **What the server does:** in the sign-in's own transaction, it makes the browser a device with a new credential and opens the session on it.
     - The credential is a random token in an `httpOnly` cookie. The server keeps only its SHA-256, in `devices`.
     - The audit log records `device.paired`, with the user as its author, then `auth.signed_in`.
   - **Its name:** the owner sees the PC in Settings → Устройства under a name the server makes from the browser's User-Agent, such as «Chrome · Windows» (`packages/api/src/platform/auth/device-name.ts`).
   - **The workshop:** the server's only one, since one install serves one workshop, which a new server makes at its first start (§6, First run).
   - **A refused sign-in** pairs nothing. A browser that isn't paired has no device to be counted by, so only its address counts, as for any sign-in (§10).

**The first PC** pairs the same way: its owner signs in as admin (§6, First run).

**Before #92,** a PC paired with a one-time code. The owner showed it in Settings → Устройства → «Подключить компьютер», and it was typed on the new PC's pairing page. A PC could get in only through someone already signed in on a paired one.
- The code stays for phones (§7.4).
- `/api/v1` only grows (§5), so `POST /devices/pairing-codes` still makes a code for a PC, and `POST /devices/pair` still takes one. The web client no longer offers either.

**Pairing codes** (`packages/api/src/modules/devices/`):
- `POST /api/v1/devices/pairing-codes` (`devices.manage`) gives a code for a phone, or a PC, with the bootstrap address, the CA fingerprint and, for a phone, the pairing QR code's text.
- A code is two groups of four characters of Crockford's base32, such as `7KQ4-M2XD`: 40 random bits, kept only as its SHA-256 in `pairing_codes`. It works once, for a device of its kind, for 10 minutes. A new code from the same user for the same kind ends the previous one, so that only the code on the screen works, and revoking the device a code was asked from ends its unused codes, as from a stolen phone. A code also works only while the user who asked for it is active and holds `devices.manage`.
- `POST /api/v1/devices/pair` (public) takes the code, what the device is (`pc` from a browser, `phone` from the app) and a name for it. A PC gets its credential as a cookie, a phone in the answer; then its user signs in. A code for the other kind gets `WRONG_DEVICE_KIND` and still works on the right device. A wrong, used or expired code always gets `INVALID_PAIRING_CODE`, and ten refused codes in 15 minutes, those for the other kind included, stop an address, with `RATE_LIMITED` and `Retry-After`, as for signing in.
- The audit log records each code given (`device.pairing_code_issued`) and each device paired (`device.paired`, with the user who showed the code as its author), never the code itself.

### 7.4 Pairing a phone

1. **Install the app:** the APK comes from the server's bootstrap page, which shows its version and SHA-256. That page is plain HTTP, so the SHA-256 to compare with is the one the web client shows over HTTPS, on its server card (from `GET /api/v1/meta`). Android asks once to allow installs from that source.
2. **The owner:** «Подключить телефон». The screen shows a QR code containing the server addresses, the port, the CA fingerprint and a one-time pairing code.
3. **The app scans the QR and connects over TLS.**
   - It accepts the server only if the certificate chain ends at a CA with that fingerprint, and it stores the CA (pinning).
   - It asks for the phone's name, which the owner sees in the list of devices. It suggests the name from the phone's settings, or else its model.
   - It exchanges the pairing code for a device credential, stored encrypted with an Android Keystore key (§13).
   - A QR code without a pairing code, such as the bootstrap page showed before #32, pairs nothing: the app asks for the owner's.
4. **Staff sign in** with their login and password (AUTH-001). Later, a PIN or a fingerprint (BiometricPrompt) gives fast unlock, and shared phones get fast user switching.

**The pairing QR code** (format 1) is a link to the bootstrap page, with the pairing data in its fragment:
`http://<address>:<bootstrap port>/#v=1&ca=<fingerprint>&p=<HTTPS port>&h=<address>&h=<address>&c=<code>`
- `v`: the format version. An app that meets a higher one asks to be updated.
- `ca`: the SHA-256 of the workshop CA certificate (DER), as 64 lowercase hex digits. The server sends the CA certificate after its own in the TLS chain, so the app checks it on the first connection.
- `p`: the HTTPS port.
- `h`, repeated: up to three LAN addresses, then the mDNS name. The link itself uses the first.
  - The likeliest LAN address comes first: addresses on interfaces that look like containers, virtual machines or VPN tunnels (Docker, Hyper-V, WireGuard and the like) go last, and IPv4 goes before IPv6.
  - Three keep the code easy to scan; the app needs only one that answers. Where the order guesses wrong, the server's listen address (`install.sh --listen`) settles it.
- `c`: the one-time pairing code.
- The app ignores parameters it doesn't know, so version 1 can still gain some.
- A phone's camera app opens the link, which leads to the bootstrap page and its APK download. A browser never sends the fragment, so the code never crosses the network in plain text.

**Before devices arrived** (R0, with sign-in), the bootstrap page showed the QR code with no code in it, and pairing only pinned the CA. The owner's screen, with a one-time code, has replaced it: the app no longer pairs without a code, and a phone paired the old way holds no credential, so it shows as unpaired and pairs again. Since the bootstrap page is plain HTTP, whoever controls the LAN at that moment could swap in their own CA, so its QR code has left the page too (#32). The page now tells a phone to pair from the owner's «Подключить телефон», whose QR code links back to it for the APK.

### 7.5 Device control and scope

- The owner can list and revoke devices and sessions. Because phones can get lost, AUTH-007 moves up from P2 to R1.
  - `GET /api/v1/devices` lists every device ever paired, revoked ones too, and marks the one that asks.
  - `POST /api/v1/devices/{id}/revoke` takes the version the client read (CONFLICT otherwise) and ends the device's sessions at once; its next request gets `DEVICE_NOT_PAIRED`. Revoking a device revoked already is a success that changes nothing, whatever version is sent, so that a retry after a lost answer does no harm. A device is never deleted, and pairing it again makes a new one.
  - **A revoked PC** is signed out: its user can sign in again, which pairs it anew (§7.3). So revoking keeps out only a PC whose users' passwords nobody at it knows or has saved. Keeping a person out needs deactivating their account (AUTH-003) or changing their password, and neither exists yet (R1): until then, revoking a PC does not keep out someone who knows a password, for example one saved in that PC's browser. A revoked phone stays out until the owner's QR code pairs it again.
  - Nobody revokes the device they are using (`OWN_DEVICE`), so that no click locks its user out; another device, or another person, does it.
  - Ending a single session without revoking its device comes with the settings screen for sessions.
- The server is reachable only on the workshop LAN. Access from outside (a VPN) is out of scope (O8).

## 8. Updates (mechanism)

The process (channels, CI pipelines, promotion) is in [release-process.md](release-process.md).

### Feeds

A feed is where a server reads channel manifests and bundles. Both kinds serve the same signed files:

| Feed | Used by | Access |
|---|---|---|
| `github` | every server: the test server and production images (O3) | this repository's public Releases, through the GitHub API, with no token |
| `https` | not built; a later option (§18) | any HTTPS host we control, with a per-installation token so a decommissioned server can be cut off |

- A feed is untrusted transport. The signature check, not who can read the feed, makes an update trustworthy.
- **Rate limit:** GitHub answers 60 API requests an hour from each address that sends no token.
  - A check reads each channel it follows with 2 requests: its release, then its manifest (or the repository, when the release is missing). A download takes one more.
  - So even a check every 15 minutes stays well below the limit.
  - A check that hits the limit fails with a warning that says when it resets, and the next check tries again.
- **Optional token:** `install.sh --feed-token-file` stores a read-only token in `/var/lib/motoservice/feed-token` (mode 0600, owned by `motoservice`).
  - The server sends it to the feed's own origin only.
  - It raises the limit to 5,000 requests an hour, or reads a private repository.
  - No server needs one now, and backups leave it out.
- **History:** until 2026-12-30 the repository was private, and the plan was one read-only token in every production image, replaced through the signed manifests. Making the repository public dropped that plan before any image shipped.

### Server

1. **Check:**
   - The server reads its channel manifest from its feed 30 seconds after start, then every `updateCheckMinutes` (default 240, so every 4 hours). The feed is `feedUrl` in config.json, by default this repository's releases. A canary server reads `stable.json` too (release-process §3).
   - It verifies the manifest's Ed25519 signature against public keys built into the server (`apps/server/src/updates/keys.ts`). Each key belongs to one channel, so the canary key can't vouch for `stable.json`.
   - **Format:** a manifest is an envelope: `{"signed": "<the manifest, as a JSON string>", "signatures": [{"keyId": …, "signature": …}]}`. A signature covers the UTF-8 bytes of `signed` exactly as served, so nothing needs canonicalizing. Several signatures let a new key sign beside the old one until every server knows it.
   - **Stale copies:** each manifest carries `issuedAt`, when it was signed. A server remembers the newest it has seen of each channel (`manifests-seen.json`) and refuses an older one, so a replayed copy can't undo a pause or a lower rollout.
   - **Choice:** the newest version that is newer than its own, hasn't failed here, isn't paused, needs no newer `minimumVersion`, has a build for this platform (`linux-x64`, or `linux-arm64` on an arm64 server, from `process.arch`), and whose rollout includes this server: `hash(installId, version) mod 100 < rolloutPercent`, with the ID from `install-id` (§9).
2. **Download:**
   - The tarball goes into `versions/` under a temporary name. The server follows every redirect itself: each address must be HTTPS (or this machine, for tests), and only those on the feed's own origin get the feed token. So GitHub's redirect for a moved repository keeps it, and its redirect to its file host goes without it.
   - Its size and SHA-256 from the signed manifest are checked. Its `bundle/` is unpacked into `versions/<new>/` and flushed to disk before `pending.json` names it.
   - **Cleanup:** each check also removes the versions the launcher no longer needs: those that failed, and those older than the running one, except the previous and any folder changed in the last day. A newer one stays, and so does a recent older one, because `install.sh` may have just put it there to try or to go back to. The version `pending.json` names stays too, unless it failed: the launcher never starts a failed version again, so such a request is spent.
3. **Schedule:**
   - The owner is told in the UI and picks when to install: now, or at a set time (default 22:00).
   - Connected clients get a warning 5 minutes before the restart.
   - **Until the settings exist (#24):** a canary server restarts into the update at once; a stable server installs it at its next restart. If no channel offers the server a newer version before then, for instance because the rollout was paused, the updater withdraws its request from `pending.json`. It marks its requests (`"by": "updater"`), so it never withdraws one from `install.sh`, and it acts only on a check that read a verified manifest from every channel. A newer version replaces the request only once it is staged. A spent request, for a version that failed to start, is withdrawn at the next check, whatever the channels say.
4. **Switch:** the server writes `pending.json` naming the new version and exits with code 75. The launcher then starts the new version (§6, The launcher).
   - **Beside install.sh:** while `install.sh` installs (its `.staging.*`, `.retired.*` or `.upgrade` folder in `/opt/motoservice`), or after it left an upgrade unfinished (`.upgrade`), the updater does nothing until it is done. After a download, and before it writes or withdraws a request, it checks again that `install.sh` hasn't started and that `pending.json` is as it read it.
5. **Start-up of the new version:**
   - If migrations are pending, it **always makes a pre-migration backup first**, however it was installed: a copy of the database in `backups/database/`, recorded in `database-changes.json` before it migrates (§9, Migrations).
   - It then migrates in one transaction (SQLite DDL is transactional), runs the integrity checks, and reports "ready" to the launcher.
6. **Outcome:**
   - **Ready:** the launcher marks the version current.
   - **Not ready after several attempts:** the launcher starts the previous version, which first puts back the copy made before the new one changed the database ([ADR 0002](adr/0002-undoing-a-failed-update.md)). Once that one is ready, the launcher marks the new one failed so it isn't retried automatically; if the previous version can't start either, the machine may be at fault and the new one stays pending, for about half an hour of such runs at most (§6, The launcher). The owner sees what happened.
7. **Rolling back later is never automatic.** Once a version has served requests, going back means losing data written since the update. Only the owner can do it, after an explicit warning: `install.sh --downgrade` from the older release (§6). It records the version it went back from in `downgraded-from`, and the updater then takes only releases newer than that, so the version left doesn't come back by itself. The older server would refuse the newer schema (step 8), so `--downgrade` lets it put back the newest copy of the database at its schema: what was written since is lost, and the database it replaced is kept in `backups/database/` (ADR 0002). Before it serves anything, the older version finishes going back as a restore is finished (§15): everyone is signed out, the unused pairing codes expire, the devices revoked and users deactivated in the database it replaced lose their access again, and the devices paired in it stay paired, so that the workshop never goes without one (`database.went_back` in the audit log). So going back never gives a lost phone back its access, whatever copy it puts back, one made before a restore was finished included. A release from before this (#81) goes back without it. Normally a fix is released forward instead.
8. **Schema guard:** an older server never opens a newer database.

### Clients

- **Web:** the server reports its version in a response header. When the version changes, browsers reload at the next safe moment, never while a form has unsaved input.
- **Android app:**
  - Each server bundle contains the APK built from the same commit.
  - The app reads `GET /api/v1/meta`: server version, API version, `minAppVersionCode` and `latestAppVersionCode`, plus `latestAppVersionName` and `latestAppSha256` when the server offers an app.
  - Fields added to a response after its first release are optional, so a newer app still reads an older server's answer (the generated Kotlin models give them defaults).
  - When a newer APK exists, the app shows «Доступно обновление» on its home screen, and updates when the person asks:
    - It downloads the APK over the pinned connection from `/app/motoservice.apk`. Older apps know only that path, so it never changes.
    - It installs nothing that doesn't match meta's `latestAppSha256`. A server offers an app only with its version name and SHA-256.
    - Android's package installer takes it in a session restricted to the app's package. Android asks the person to confirm, and installs only an APK with the installed app's signing key and a higher version code.
    - The first time, the person lets the app install apps (Android's «install unknown apps» setting); the update goes on when they come back.
    - Android stops the app to replace it, so the person opens it again. The app checks meta again whenever it comes back to the front.
  - Below `minAppVersionCode`, the app blocks work until it is updated: the home screen offers only the update.
  - The development build (version code 1) is never offered an update, since a release carries another signing key.
- **Compatibility rule:**
  - Changes to `/api/v1` are additive only.
  - A breaking change needs `/api/v2`, and v1 stays for at least one stable release. oasdiff enforces this in CI.
  - So a phone that hasn't updated yet keeps working after a server update.

## 9. Data

**Location:** the data lives only on the server, in `/var/lib/motoservice/`.

```
motoservice.db     SQLite database (WAL)
attachments/       files named by UUID; metadata lives in the `attachments` table
tls/ca/            workshop CA; losing it means pairing every device again
tls/server.*       server certificate and key, issued again whenever needed
backups/           backups: gzipped tar archives, each with its manifest first (§15)
backups/database/  copies of the database made before each change to it, plain SQLite files (§8)
backups/replaced-<time>/  what a restore replaced, as it was (§15)
database-changes.json  the latest changes to the database and their copies: kept, tentative or undone
state.json         launcher state: the current, previous and failed versions
pending.json       a version to try at the next start, from the updater or install.sh
install-id         random ID made at the first update check; picks the rollout bucket (§8)
downgraded-from    the newest version install.sh --downgrade went back from; the updater skips it and older ones (§8)
manifests-seen.json  when the newest manifest of each channel was signed; an older copy is refused (§8)
```

**Files are never written in place** under `tls/` and `attachments/`: a new file is written under a `.tmp` name, then renamed over the old one. A backup's hard links then keep the old file as it was (§15).

**Conventions**
- **IDs:** UUIDv7 text primary keys, time-ordered and safe for a later merge into a shared database.
- **Document numbers:** human-readable numbers come from a per-workshop counter table, `document_counters`, with a row per workshop and type of document, such as `work_order`. The counter is incremented in the same transaction that creates the document, so a refused create takes no number.
- **Workshop ID:** every business table has `workshop_id` (spec §10.2), even though one install serves one workshop.
- **Money:**
  - Stored as INTEGER minor units, with a currency code on the document.
  - JS floating-point arithmetic is never applied to money.
  - `Money` is a branded integer type in `packages/domain`. Multiplying by a quantity or a discount goes through domain helpers with one rounding rule: half-up to the minor unit, per line.
- **Quantities and discounts:** quantities are INTEGER thousandths (0.5 l of oil = 500). Discount percentages are basis points.
- **Time:**
  - Instants are INTEGER Unix epoch milliseconds, UTC, displayed in `workshops.timezone` (an IANA name).
  - Dates without a time are `YYYY-MM-DD` text.
  - **The server is the clock:** it sets every document timestamp, and client clocks are never trusted.
- **Optimistic concurrency:**
  - Mutable business rows carry a `version`.
  - An update must name the version it read. On a mismatch the server returns CONFLICT, and the client asks the user to reload rather than overwriting someone else's change.
- **Statuses:** TEXT columns with a CHECK constraint listing the allowed values. Transition rules live in `packages/domain`.
- **Migrations:**
  - The schema changes only through committed Drizzle migrations. `packages/db/src/schema.ts` is the schema in Drizzle's terms, and drizzle-kit generates each migration from a change to it.
  - **STRICT tables:** before a generated migration is committed, each of its `CREATE TABLE` statements gets `STRICT`, which Drizzle can't express, so that SQLite refuses a value of the wrong type, such as a REAL in a money column. A test fails on any table that isn't.
  - What Drizzle can't express at all, such as triggers, goes into a custom migration (`drizzle-kit generate --custom`).
  - A migration that shipped in any release, canary or stable, is never edited again. CI enforces this, and checks that the migrations match the schema (release-process §8).
  - **The runner** (`packages/db`) applies all pending migrations in one transaction and records each in `schema_migrations` with the SHA-256 of its file. The schema version is how many it holds.
  - Foreign keys are off while it migrates, as SQLite requires for recreating a table: dropping the old table would otherwise run its children's `ON DELETE` actions. `foreign_key_check` must find nothing before the commit.
  - **Schema guard:** a database holding a migration the server doesn't know, or one that differs from the server's, is refused (§8, step 8).
  - **Undoing a failed update** ([ADR 0002](adr/0002-undoing-a-failed-update.md)): before migrating, the server copies the database and records the change in `database-changes.json`. A change is tentative until the launcher makes its version current. Each start keeps the changes of the current version, then undoes the tentative changes of any other version by putting back the copy made before the first of them, after checking it.

**Enforcement inside the database** (what can be kept from spec §10.2 without RLS)
- `PRAGMA foreign_keys=ON`. Composite foreign keys on `(workshop_id, id)` make references across workshops impossible.
- Triggers that `RAISE(ABORT)`:
  - on UPDATE or DELETE of `audit_log` and `stock_movements`;
  - on DELETE of posted or closed documents and of posted payments.
- `PRAGMA recursive_triggers=ON`: without it, the row that `INSERT OR REPLACE` deletes fires no DELETE trigger, so a REPLACE would rewrite what those triggers keep. Every trigger only raises, so none recurses.
- Unique constraints:
  - document number per workshop;
  - SKU per workshop, when present;
  - barcode per workshop;
  - idempotency key;
  - source document per stock movement.
- **Client–vehicle check:** `create_work_order` checks at insert time that the vehicle belongs to the client. This is deliberately not a foreign key: a vehicle's owner can change later (VEH-008), and old orders must keep their original client.
- **Stock balance:** derived from posted movements. A `stock_balances` cache may be kept in the same transaction. It is written only by posting operations, and the integrity check recomputes it.

## 10. Security model

Spec §2 and §12 assume a hosted backend with RLS. In this edition:

- **Threat model:**
  - Staff reading data beyond their permissions.
  - Anyone else on the workshop Wi-Fi, including customers if the guest network isn't separate.
  - Lost or stolen phones.
  - Tampering with closed documents.
  - Theft of the server box. Anyone with OS access to `/var/lib/motoservice` can read the database unless the disk is encrypted (O5).
- **Network:**
  - TLS on the LAN.
  - Only devices with a valid credential reach the API: a phone gets one with the owner's pairing QR code (§7.4), a browser by signing in (§7.3). Devices can be revoked.
  - The `Host` header is checked to block DNS rebinding.
  - Login is rate-limited, and request sizes are limited.
  - The wizard strongly recommends a guest Wi-Fi that is isolated from the staff network.
- **Android app:**
  - It trusts only the pinned workshop CA, never the system CA store, for the server.
  - Cleartext traffic is disabled (network security config).
  - The device credential is encrypted with an Android Keystore key.
  - The local cache holds the minimum and is wiped on sign-out and when the device is revoked. The upload queue is kept apart from it, encrypted with a Keystore key, and may outlive a sign-out by up to 7 days (§13).
- **Authentication** (`packages/api/src/platform/auth/`):
  - Local accounts (`users`). Passwords are hashed with scrypt from `node:crypto` (N = 2^15, r = 8, p = 1), stored with their parameters so that stronger ones can come later. A login is unique in the workshop whatever its case.
  - **Two credentials:** the device credential, from pairing, and the session token, from signing in. A phone pairs with the owner's code (§7.4); a browser pairs with its first sign-in, which gives it both (§7.3). Both are 256 random bits; the server keeps only their SHA-256, in `devices` and `sessions`. A pairing code, which a phone's QR code carries, is only good for 10 minutes and once (§7.3).
    - A browser keeps them in `httpOnly`, `Secure`, `SameSite=Strict` cookies (`motoservice_device`, `motoservice_session`), out of reach of the page's scripts.
    - The app, which has no cookie jar, sends them in the `X-Motoservice-Device` and `X-Motoservice-Session` headers, and gets its session token in the sign-in response.
  - **Sessions** live on the server. One ends when the user signs out, after 12 hours unused, 30 days after it began, or when its device is revoked or its user deactivated, whichever comes first. Deactivating a user ends their sessions at once, not only new ones (AUTH-003), and their unused pairing codes stop working, since a code works only while its user is active (§7.3). A sign-in ends the session whose token the request carried, as when someone else signs in on a shared PC. The two limits are API options until the settings screen exposes them.
  - **Signing in** (`POST /api/v1/auth/sign-in`):
    - **Pairing:** it pairs a browser that isn't paired yet (§7.3). The app's phone must be paired already, and gets `DEVICE_NOT_PAIRED` otherwise: a request with either of the app's headers counts as the app's.
    - **The first owner** signs in as `admin` with the password `admin`, and must choose a password of their own first (§6, First run).
    - **Refusals:** a wrong password, an unknown login and a deactivated user get the same `INVALID_CREDENTIALS`, after the same scrypt work.
    - **Limits:** five failures in 15 minutes stop the device, and twenty stop the address, with `RATE_LIMITED` and `Retry-After` until enough failures are 15 minutes old. A browser that isn't paired counts by its address only, in a count of its own apart from the paired devices at that address: anyone may try from it, and their failures never lock the workshop's own devices out. That matters behind a proxy, where every visitor shares its address, as on the test server (CLAUDE.md).
    - **Since #92,** anyone on the LAN can try passwords from a browser without first being given a code. So the password, and that limit per address, are what stand in the way: about 1,900 guesses a day from one address. Here, and for the pairing codes, an IPv6 address counts by its /64, since a client can take any address of it (privacy extensions do so on their own), and an IPv4-mapped one (`::ffff:a.b.c.d`) counts as its IPv4 address (#60). On a LAN, then, every IPv6 device on its prefix shares one count, as the APK download's limit already does. An attempt counts as failed from its start until it succeeds, so that attempts sent all at once can't get past the limit while their passwords are checked. The counts live in memory. Each sign-in, refused or not, and each sign-out goes into the audit log, never with the password or a login that was tried.
  - A PIN or fingerprint on paired phones, and auto-lock after inactivity, come with the app shell.
  - There is no self-registration; the first owner is the one a new server makes, `admin` (§6, First run).
  - **A password to change:** a user with `must_change_password` set reaches only the routes that change it (`servedBeforePasswordChange`); every other answers 403 `PASSWORD_CHANGE_REQUIRED`, and the session says `passwordChangeRequired`. Only the default owner has it so far; AUTH-002 may give it to new staff accounts.
  - **Before #93,** the owner got a one-time recovery code at setup, as a stand-in for AUTH-006, kept only as its scrypt hash (`users.recovery_code_hash`). It never reset a password, and no server makes one any more: AUTH-006 needs another way, such as the owner resetting a password from a shell on the server.
  - **Logins** of new accounts are letters of any script, digits and `.`, `_`, `-` and `@`, at most 64 (`packages/domain/src/accounts.ts`), and passwords at least 8 characters. Signing in takes any text, so that an account keeps working whatever the rule becomes.
  - **The device cookie** lasts 400 days, the most Chrome and Edge keep any cookie, and each sign-in in the browser sets it again, so that a PC in use stays paired. A PC whose cookie is gone pairs again as it signs in, as a new device.
- **Authorization:**
  - Enforced on the server, and enforced structurally. Every route declares its access in its config (`packages/api/src/platform/access.ts`):
    - `public: true` for the setup's state and its list of backups, pairing, sign-in, meta and the app download;
    - `signedIn: true` for what any signed-in user may do, such as signing out;
    - otherwise `requires: [<permission codes>]`, codes of the permission catalog.
  - A test walks the registered routes and fails on any route without a valid declaration; registering one stops the server from starting. The plain-HTTP bootstrap server can register only public routes.
  - **At request time**, before any handler runs: no paired device is 401 `DEVICE_NOT_PAIRED`, no live session 401 `UNAUTHENTICATED`, a password still to change 403 `PASSWORD_CHANGE_REQUIRED`, and a missing permission 403 `FORBIDDEN`, naming it. A server in safe mode answers 503 `SAFE_MODE` first, on every route under `/api/` but meta, the setup's state and its list of backups, and, to a browser, signing in and those that restore a backup (§15).
  - **The permission catalog and the presets** live in code (`packages/domain/src/permissions.ts`). A user holds one or more `permission_sets`: a preset (owner, receptionist, mechanic, seller, finance), whose permissions come from the code so that a release can extend them, or a set the workshop made, listed in `permission_set_permissions`. The owner preset holds every permission. A code or a preset the running release doesn't know, as after going back to an older one, grants nothing. A code may imply others (`IMPLIED_PERMISSIONS`): the server gives a caller the codes their sets hold and the codes those imply, so `work_orders.read_all` alone reads work orders, though each of their routes requires `work_orders.read`.
  - Permission-matrix tests (every route × every role preset, plus an unpaired device and a signed-out one) replace the spec's RLS tests (`packages/api/src/permission-matrix.test.ts`).
  - When the caller lacks the permission, the server removes finance and cost fields from responses (spec §15, critical case 1).
- **Audit:**
  - `audit_log` is written in the same transaction as the change, and a trigger keeps it append-only.
  - It records the changed fields, not full copies of personal data.
- **Files:**
  - Served only by `GET /api/v1/files/:id`, after checking the session, the device, the permission and the linked entity.
  - The app's APK is no such file: it is the release artifact, public on GitHub Releases too, and a phone downloads it before it is paired (§7.4). So both of its routes are public, and each address may start 10 downloads a minute (429 `RATE_LIMITED` after that).
  - Upload type and size are limited.
  - Images are downscaled on the device before upload.
- **Updates:**
  - Manifests are signed with Ed25519. The stable signing key is a secret of the `stable` environment: only `main` can use that environment, and only the promotion workflows name it (release-process §4).
  - Servers read the public Releases with no token (O3), so no production image holds a credential for GitHub.
  - The repository is public, history included: the source, the docs and the test-server notes (the host alias, its LAN address and the sudo user's name, though no password).
  - So it must never hold secrets. CI's `secrets` job scans the whole history with gitleaks, and GitHub's push protection refuses known kinds of tokens. A scan of the history on 2026-12-30 found no keys or tokens.
  - **APK signing key:**
    - It was generated once, on 2027-01-01, and is stored as GitHub Actions secrets (`ANDROID_KEYSTORE`, `ANDROID_KEYSTORE_PASSWORD`); release-process §4 lists its copies. Only `canary.yml`, and later `promote.yml`, sign with it, with `apksigner` after the build, so Gradle never sees it. Every other build of the app is a debug build, or an unsigned release build.
    - Its certificate's SHA-256 is in `packaging/app-signing.json`, and a release refuses an APK with any other signer.
    - If it is lost, every phone must uninstall and reinstall the app.

## 11. Backend structure

```
apps/server/src/
  main.ts                 composition root: listeners, static web assets, API mount, DNS-SD
  host/                   the only OS-specific code: Linux production profile + development profile
  updater/                manifest check, signature verification, download, staging
packages/api/src/
  modules/<module>/       clients, vehicles, work-orders, payments, scan, devices, ...
    routes.ts             REST routes: zod schemas, `requires`, then a call into a use case
    use-cases/*.ts        one file per operation, keeping the spec §11 names
                          (create_work_order → createWorkOrder)
    repo.ts               Drizzle queries for this module
  platform/               transactions, idempotency, audit, auth, devices, permissions,
                          files, tls, change events, OpenAPI export
packages/domain/          pure logic with no IO: money, quantities, status machines,
                          reading rules, totals, code parsing (VIN, label payloads)
packages/contracts/       zod schemas shared by the routes and the web client;
                          openapi.json generated from the routes (committed, never hand-edited)
```

Rules:
- **One transaction per mutation:**
  - Every mutation runs as one synchronous better-sqlite3 transaction.
  - **Never `await` inside a transaction.** better-sqlite3 transactions are synchronous, so async work started inside one finishes after the commit.
  - File IO goes before or after the transaction. The transaction helper's type rejects functions that return a Promise.
- **Idempotent postings:**
  - Posting operations (sales, payments, stock receipts, returns, closing an order), creates and readings take an `Idempotency-Key` header: required, 1 to 100 letters, digits, `-` and `_`, such as a UUID (`idempotencyHeaders` in `packages/contracts`).
  - The key and the result are stored in `operations` inside the same transaction, and a repeated call returns the stored result. The app's upload queue retries safely.
  - A result that holds personal data, such as a new client, is stored as the new record's id, and a retry answers with the record as it is now.
  - A key belongs to the device that sent it. The same key with another request, or from another device, is refused with `IDEMPOTENCY_KEY_REUSED`, and never answered with a result meant for someone else.
- **Paged lists:** a list that can grow without bound answers `{ items, nextCursor }`, a page at a time (`limit`, at most 200). The cursor is opaque and holds the last row's sort key and id, with the filters it was made for; a cursor sent with other filters is `BAD_REQUEST`.
- **Possible duplicates:** a form asks a check route (such as `POST /clients/duplicates`) before saving and shows the matches. The save answers `POSSIBLE_DUPLICATE`, with no list, unless the request confirms, so that the `Error` response keeps its shape.
- **Amounts:** an amount, such as a service's `price`, is a whole number of minor units (kopecks for RUB), in requests and responses alike: never a float or a decimal string. The session's `workshop.currency` names the workshop's currency.
- **Server-side totals:** `packages/domain` computes all totals on the server. Clients never send totals.
- **Change events:**
  - `GET /api/v1/events` (SSE) publishes `{ entity, id }` after each commit, and clients invalidate their cached data.
  - Events carry no data. Clients always refetch through permission-checked routes.
- **Scan resolution:** `POST /api/v1/scan/resolve` says what a scanned code refers to:
  - a workshop label → the entity it names;
  - a barcode → the matching products;
  - a VIN → the matching vehicles;
  - an unknown code → an offer to create a record or link the code.
- **Portable code:**
  - Use `node:path` for every path. Never assume a case-sensitive or a case-insensitive file system.
  - No shell commands outside `host/`. Text files use LF line endings (`.gitattributes`).

## 12. Web client (PCs)

- **The full CRM.** Desktop-first, but responsive (spec §4) so it still works on a tablet or a phone browser.
- **Navigation (spec §4):**
  - The eleven sections of the menu, each with its own route. A section that isn't built yet shows a placeholder.
  - On a PC the menu is a sidebar. Below 1024 px it is a drawer behind a menu button: a modal `<dialog>`, because the drawers of component libraries inject a `<style>` element, which the CSP refuses.
- **Strings and formatting:**
  - Every user-facing string lives in a typed Russian message catalog, `packages/i18n/src/ru.ts`. Lint bans string literals in JSX (`react/jsx-no-literals`).
  - Currency, numbers, plurals and dates are formatted through `Intl` with `ru-RU`, by the formatters in `packages/i18n`. Dates use the workshop's timezone, which the formatters take as an argument.
  - Money and quantities reach `Intl` as exact decimal strings, never through a float.
- **Theme:** the dark theme tokens (graphite/black, red accent) are defined once in `packages/ui`, which is built on shadcn/ui.
- **USB scanners:** a keyboard-wedge scanner types a code as a fast burst of keystrokes, which the client tells from typing and routes to `scan/resolve`.
  - A scan is at least 6 characters, each within 40 ms of the last, ended by Enter. Both numbers are settings.
  - Each character is read from `KeyboardEvent.code` as a US keyboard types it. A scanner sends US key codes whatever the PC's layout, so with the Russian layout on, `event.key` holds Cyrillic, and only the code is intact.
  - A scan anywhere on the page while no text field has focus, or into a field marked scan-aware (`data-scan-input`), is resolved. A scan into any other field stays typing.
- **Printing:**
  - Print views (work order, intake act, labels) are HTML pages with `@page` sizes, printed with `window.print()`.
  - «Сохранить как PDF» in the print dialog covers WO-012.
  - The menu, the header and the banners are never printed, so any page prints its content alone.
- **PWA:**
  - The service worker caches only static assets. There is no offline data (spec §1.3).
  - When the server is unreachable, a clear «Нет связи с сервером» banner appears.
- **Serving:** the server serves the built client from its HTTPS origin. Any path outside `/api/` without a file extension gets `index.html`, so client-side routes load. Hashed assets are cached for a year, and a Content-Security-Policy allows scripts and styles only from the origin.
  - The client imports only types from `packages/contracts`, which lint enforces. Its zod schemas would load zod, which tries `new Function` when it loads; the CSP refuses that, and Chrome reports it in the console. The limits the forms check, such as the password's length, are in `packages/domain`, which the contracts take them from.
- **Saving:** a mutation shows success only after the server confirms it. On failure, the UI shows a clear Russian message and keeps the user's input (spec §13).
- **Timeout** (`apps/web/src/api/client.ts`): an API call that hasn't had the server's whole answer within 30 s gives up, as on a lost connection, so that a connection that hangs, rather than failing, never locks a form in «Сохраняем…».
  - A save that times out says it can't tell whether it was saved, and keeps its input. Sent again unchanged, it carries the same `Idempotency-Key`, or the same `version`, as after any lost answer. A read that times out counts as a network error: retried once, then shown as its page shows one.
  - The caller's own cancelling, such as a query TanStack Query drops, stays a cancel.
  - Left out are the calls the server answers only once a long job is done, which takes as long as the data is big: making a backup, and restoring one, in Settings and at the setup (§15). So are a backup file's upload (XMLHttpRequest) and download (a plain link).
  - The timer is `AbortSignal.timeout`, which Playwright's clock fakes: the E2E tests pass the 30 s without waiting for them.
- **The browser's network state** (`apps/web/src/main.tsx`): queries and mutations are sent whatever the browser says of its network, rather than held until it says it is online, as TanStack Query holds them by default. The server is on the LAN, which needs no internet, and a browser may say it is offline while the LAN works. A request that can't reach the server fails as on any lost connection: a read says so within seconds, and a save keeps its input, rather than either waiting for the network.
- **Signing in** (`apps/web/src/auth/`): the client asks `GET /api/v1/auth/session` what the browser may do, and keeps the answer in the query cache.
  - **A signed-in PC** gets the CRM, with the user's name and «Выйти» below the menu.
  - **A paired PC without a session** gets the sign-in screen, which then opens the page that was asked for. A wrong password clears the password and keeps the login. `RATE_LIMITED` says how many minutes to wait, from `Retry-After`.
  - **A PC that isn't paired** gets the sign-in screen, since signing in pairs it (§7.3). While the server waits for its setup, the screen says to sign in as admin with the password admin (§6, First run).
  - **A PC signed in with a password to change** gets nothing but the setup, or the restore in its place (§6, First run).
  - **A server in safe mode** gets every PC the safe-mode sign-in screen, then, signed in as admin, the restore page (§15).
  - **A request refused** with `UNAUTHENTICATED` or `DEVICE_NOT_PAIRED` makes the client ask again. A session that ends while the CRM is open (it ran out, or someone ended it) gets a sign-in dialog over the page, which stays as it was, so nothing typed is lost. If someone else signs in there, the page goes to the start, and the previous user's data leaves the cache; if the same user does, what the page shows is asked for again, since what failed meanwhile isn't retried by itself. A PC whose pairing ends, such as when the owner revokes it, drops the page and the user's data at once, and shows the sign-in screen.
  - **Signing out** shows the sign-in screen once the server confirms. A network error says so, and the user stays signed in.
  - Refusals (4xx) are never retried. A network error or a server error (5xx) is retried once, then shown, and the last answer stays on screen. Where the browser stands and whether the server waits for its setup are then asked again every few seconds, so a screen that says the connection is lost or the server failed clears by itself.
  - An answer the page learns another way (signing in or out, finishing the setup) first cancels a request for where the browser stands that is still under way, so that its older answer never lands on top.
  - The session carries the workshop's name and time zone, in which the client shows every time (the workshop's time zone, not the PC's). The field is optional in the contract, since it came after the session's first release; for an answer without it, the browser's zone stands in.
- **Devices** (Settings → «Устройства», `apps/web/src/devices/`), for users with `devices.manage` (§7.3–7.5):
  - The list of devices, the newest first: kind, name, when paired, when last used or revoked, and «Это устройство» on the PC itself, which has no «Отключить».
  - The page says that a PC pairs by itself as someone signs in on it (§7.3). «Подключить телефон» shows the pairing QR code (`packages/ui` draws it with lean-qr) and until when it works; the code inside it is never shown, since nobody types it. «Новый QR-код» replaces the code on screen; closing the dialog reads the list again, since a phone may have paired meanwhile.
  - «Отключить» asks first, and the list shows the device as the server's answer has it. A `CONFLICT` closes the dialog, says that the device changed, and reads the list again; a network error says the page can't tell whether the device was revoked, and keeps the dialog for another try, which the server answers as a success if it was.

## 13. Android app

**Scope: the mobile workspace**
- pairing, sign-in, PIN or fingerprint;
- my work orders;
- the order card: status changes, comments, photos;
- scanning to open a record (workshop labels, VIN labels);
- product scanning (R2): lookup, adding to an order or sale, stock receipt, stock counts;
- storage intake and pickup photos (R3).

Everything else stays in the web UI on PCs.

**Architecture**
- Single activity, Jetpack Compose, MVVM (ViewModel + StateFlow), and a repository layer over the generated API client.
- **The API client:** `pnpm api:generate` writes it from `openapi.json` into `ru.motoservice.crm.api.generated`, committed like the contract:
  - kotlinx.serialization data classes for the schemas, and `MotoServiceApi` with one suspend function per operation;
  - the hand-written `ApiTransport` sends the requests over the pinned OkHttp client, and turns error responses into `ApiException`, which carries the contract's error code;
  - for an older app to keep working with a newer server, enums are plain strings, integers are all `Long`, and unknown properties are ignored;
  - request and response bodies are named object schemas (`.meta({ id })`), which can gain properties later, where a bare list or value couldn't;
  - the generator (`packages/api/src/kotlin-client.ts`) covers what the routes' zod schemas produce, and fails on anything else rather than guess: unsupported types, bodies that aren't named objects, class names that would collide. It needs no JVM, so every TypeScript developer can run it.
- **The account** (`ru.motoservice.crm.account`): the phone's pairing and the user signed in on it.
  - **Secrets:**
    - The device credential, the session token and the id of the user it is for are sealed with an AES-256-GCM key in the Android Keystore, with the slot's name as the associated data, so one can't stand in for the other. The user's id lets the phone show a user's unsent records after a restart, before the server names the user (below); one the Keystore fails to open reads as unknown for the moment, and never keeps the phone from starting.
    - They are kept in the app's private preferences, which backups leave out (`allowBackup="false"` and the data extraction rules).
    - A secret that will never open is forgotten, and the phone pairs or signs in again: the key is gone, the tag check fails (a changed byte, or a secret moved to another slot), or what is stored isn't Base64.
    - Any other Keystore failure may pass, as it does now and then on some budget phones (#69). A runtime error counts too, such as the `NullPointerException` of a keystore daemon that is restarting, so it never crashes the app. The phone then keeps everything: the pairing, both secrets and the local cache. Home says that the phone couldn't open its keys, and offers «Повторить», which reads them again and says so when they still don't open. Coming back to the app reads them again too, quietly. «Отключить от сервера» stays, for a failure that doesn't pass.
    - Forgetting every secret, as disconnecting, a revocation and pairing do, deletes the key as well, as far as the Keystore lets it. The next pairing then seals with a new key, even when the old one no longer works at all. So the account's key has an alias of its own (`ACCOUNT_KEY_ALIAS`), which nothing else the app seals may share.
    - On Android 8–11 the old keystore daemon reports some passing failures as a key that is gone, so such a hiccup can still unpair the phone (#151).
  - **Requests:** every request carries both, in `X-Motoservice-Device` and `X-Motoservice-Session`.
  - **What the server's answer ends:**
    - `DEVICE_NOT_PAIRED`: the phone forgets the credential, the session token, the pinned server, the local cache and every user's upload queue, and says that the owner disconnected it.
    - `UNAUTHENTICATED`: the phone forgets the token and the cache, pauses that user's upload queue, and asks to sign in again.
    - `PASSWORD_CHANGE_REQUIRED`: the phone notes it for that session, whose upload queue waits (below).
    - An answer to a request sent before the phone paired or signed in anew changes nothing.
  - **What the phone has yet to say:** a revocation, an ended session, and how many unsent records went with the pairing, as when a worker learned it with no screen open, are kept in plain preferences (`AccountNotice`: flags and a count, nothing personal) until Home has shown them once. So the next screen says them even in a new process, and the screen after doesn't.
  - **Checks:** the app asks `GET /api/v1/auth/session` at start and whenever it comes back to the front, so a revocation or an ended session shows at once.
  - **The local cache:** the app's cache directory, wiped whenever the session ends. An update being downloaded stays. Room joins it when it arrives. The upload queue is the one thing that outlives a session (below).
  - **Signing out** ends the session on the server, and forgets it on the phone even when no server answers. The session then expires on the server.
  - **«Отключить от сервера»** forgets the server and all the phone had from it, the upload queue included, and ends the session if the server answers. With items waiting, it asks first. The phone stays in the owner's list until the owner revokes it.
- A Room cache for lists.
- **Upload queue** (`ru.motoservice.crm.uploads`):
  - A queue of API requests for photo uploads and postings, each carrying the `Idempotency-Key` made with it, so retries never double-post.
  - **Whose:** each item belongs to the user who made it, and is sent only under that user's session, once the server has named the user: after a restart the queue asks `GET /api/v1/auth/session` first. Another user signed in on the phone neither sees nor sends it.
  - **Order:** the items of one group, such as a work order, go in the order made. Other groups, and items of no group, don't wait for them.
  - **The one thing that outlives a session:** at sign-out the user keeps their waiting items for their next sign-in on the phone, or deletes them. Kept items still unsent 7 days after the sign-out are deleted, by a WorkManager work set for that time or at the next start, and that user's next sign-in says so.
  - **Storage:** one JSON file in the app's `noBackupFilesDir`, which backups leave out, written whole to a file beside it, synced, that then takes its place, and the directory is synced too, so the file always holds the queue as it was before a change or after it, even when the phone loses power.
    - Whose an item is and where it stands are in the clear, so the queue can be ordered and counted without opening anything.
    - What an item sends, its key and its label are sealed with AES-256-GCM in the Android Keystore, with the item's id, owner, group and kind as the associated data.
    - The file carries its format. One of an older format is upgraded as it is read; one of a newer format, as after a downgrade, is refused and left as it is; a file that isn't a queue at all is set aside as `queue.json.unreadable`, and the queue starts empty. No record is ever dropped unseen: only unpairing deletes them all.
    - Room isn't used for it: it would bring an annotation processor for one small table, while the file needs none, and the queue's rules run in JVM unit tests.
  - **Its own Keystore key** (`UPLOAD_KEY_ALIAS`), apart from the account's, which goes whenever the phone forgets its secrets. Dropping the queue deletes its key too, so a key that no longer works gives way to a new one. An item is sealed under the queue's lock, and joins the queue only if no drop came since it was made, so none is ever kept sealed with a key a drop deleted.
  - **Dropped with the pairing:** a phone paired again starts with an empty queue, as a new device, so that a new pairing, maybe with another server, never sends what was queued under the old one. The server itself would refuse an old key from a new device (`IDEMPOTENCY_KEY_REUSED`) rather than post it twice, since it ties a key to the device that sent it: dropping is a choice, not what keeps a posting single. So every user's items go:
    - on a revocation;
    - on «Отключить от сервера»;
    - on pairing anew, which isn't kept when the old queue can't be deleted;
    - at a start that finds the pairing unreadable or incomplete.

    The revocation's message, and the one after such a start, say how many items went.
  - **While the Keystore fails to open the account's secrets** for the moment (#69), the queue stays as it is, and nothing is sent until they open.
  - **Sending:**
    - WorkManager runs one sending at a time. It runs again with exponential backoff from 30 seconds while something waits, and at once when an item is queued or retried, someone signs in, or a network comes back.
    - It waits for any network: from Android 9 on, a network request without the internet and validated capabilities, and without NOT_VPN (`Constraints.Builder.setRequiredNetworkRequest`, WorkManager 2.12), so that the workshop's Wi-Fi without internet access counts, and WorkManager starts the sending once the phone has a network even when the app's process ended. Android 8 can only wait for a validated network, which that Wi-Fi may never be: there the sending waits for none. While the process lives, the phone's network callback starts it at once when a network comes back; where the phone refuses that callback, the backoff alone does. Without any network, nothing is tried and no try counts.
    - The item being sent is marked as on its way: signing out with «Удалить и выйти» waits for it, up to two minutes, and starts no other meanwhile, so that nothing deleted is sent afterwards.
  - **What the server's answer does:**
    - 5xx, 408 and 429 are failed tries, and so is the phone failing to open an item: whatever the Keystore throws, a key that reads as gone included, since on Android 8–11 a passing failure can read so (#151). After each, the item waits its own backoff, from 30 seconds and twice as long after each next one, up to 5 hours, or the `Retry-After` when that is longer, so that no sending started at once, as a new item starts one, counts a second try sooner. After 10, an item is stuck until the user retries it, with the same key; one whose key is truly gone so ends as «Не удаётся отправить», and the user deletes it.
    - A try that reaches no server, as off the workshop's network, isn't a failed try: no host answering (no route, refused, a timeout, a name that doesn't resolve) or an answer lost on its way counts nothing, the sending ends, and the item waits as if there were no network.
    - An item that opens, but as nothing this app writes, or isn't Base64, is refused as unreadable.
    - Any other 4xx refuses the item, with its code.
    - 401 `UNAUTHENTICATED` ends the session, and the user's items wait for their next sign-in.
    - 403 `PASSWORD_CHANGE_REQUIRED` pauses them until the user signs in again, or changes the password in the app, whose screen (#155) is to call `UploadSessions.resume()`. The account notes it for the session that was answered, never a later one. It is kept in memory only: after a restart the queue tries once more, and the server says so again.
  - **On screen:** Home offers «Неотправленные записи: 3» while the user has any. The list shows each item as «Ждёт отправки», «Не удаётся отправить» or «Не отправлено», with «Повторить» for a stuck one and «Удалить» for a stuck or refused one. The list, its count, «Повторить», «Удалить» and the sign-out question go by the user id the phone keeps with the session, so that after a restart they work before the server names the user, off the workshop's network too; sending still waits for the server to name the user. Signing out counts and deletes only what will still be sent: waiting and stuck items.
  - Its rules and texts are in the [work orders](modules/work-orders.md) feature spec, under App.
  - Apart from this queue, nothing is created offline in v1 (spec §1.3).

**Look and language**
- **Strings:** Russian, in `res/values/strings.xml`, the only locale. Android Lint `HardcodedText` is an error.
- **Theme:** dark graphite/black with red accents. Touch targets are sized for gloved hands.
- **«О программе»,** from Home: the app's version, and the licence texts of the libraries it is built with, which their licences ask to go along with it (#44). `apps/android/buildSrc` writes them into the APK's assets as `THIRD-PARTY-NOTICES.txt`, from:
  - each library's POM, or its parent's, for its licences;
  - its own licence and notice files;
  - Google's notices for the code its libraries bundle;
  - the texts `apps/android/licences/` supplies, among them the notices for code and data a library holds without declaring it.

  The build fails on a licence it doesn't know, and on a library under MIT or BSD without its own copy of the text.

**Platform:** minimum Android 8.0, API 26 (O10). The app ships as **one universal APK**, decided in Phase 0. Per-ABI splits would save a few megabytes, which matter little on the workshop LAN. But the server would have to pick an APK for each phone, and the compatibility test runs the stable APK on an x86_64 emulator.

**Testing**
- JVM unit tests for ViewModels and mappers.
- Compose UI and instrumented tests on an emulator in CI.
- ML Kit decoding tests on bundled photos of real codes.
- A compatibility smoke test: the previous stable app against the new server (canary pipeline).

## 14. Scanning

**What can be scanned**

| Code | Typical source | Result | Ships with |
|---|---|---|---|
| Product barcodes: EAN-13/8, UPC-A/E, Code 128 | parts, tyres, consumables | product card and stock; add to a sale or work order; stock receipt and counts in continuous mode | R2 (inventory) |
| Workshop QR labels printed by the app | work-order tag on the keys or vehicle; vehicle sticker; storage place; shelf or bin | opens the entity | work-order tags R1; shelf labels R2; storage places R3 |
| VIN labels: Code 39, Data Matrix, QR | stickers on some frames and documents | finds the vehicle, or prefills a new one | R1 (vehicles) |
| Photos | intake, damage, before/after, documents | attachments on the entity, via the upload queue | R1 (WO-011) |

**Not planned yet:** OCR of stamped VINs, number plates or documents. Recognition on stamped metal is unreliable, and document OCR processes personal data. It can be revisited later behind a feature flag.

**How it works**
- **Phones:**
  - CameraX with the ML Kit analyzer, using the bundled model, so it works without Google Play Services.
  - Rear camera, autofocus, torch toggle.
  - Each read confirms with vibration and a sound. Stock receipts and counts use a continuous mode.
  - ML Kit reads 1920 × 1080 frames (sensor coordinates; the closest smaller ones on a phone without them), so a 17-character Code 39 VIN label across the frame gets 3–4 px per module. CameraX's default, 640 × 480, leaves it under the 2 px ML Kit needs.
  - **Misreads:** QR, Data Matrix, Aztec and PDF417 correct errors, and EAN, UPC, Code 128 and Code 93 carry check characters. Code 39, Codabar and ITF carry none, and a blurred frame can turn one code into another valid one (CI saw a VIN read with two characters wrong). Like a hand-held scanner's redundancy setting, the app accepts a code of those formats only once it reads the same text twice in a row.
- **PCs:** keyboard-wedge USB/Bluetooth scanners. The browser has no camera scanning.
  - How the web client tells a scan from typing, whatever the keyboard layout: §12.
  - **Letter case:** a scanner in its default mode presses Shift for every capital. One set to make up for Caps Lock (an option on Honeywell and Zebra scanners) turns the case of every letter around while the PC's Caps Lock is on. The client can't tell the two apart, so the server matches codes regardless of case:
    - a label's `MS1` and type are read in any case;
    - a VIN comes back in capitals;
    - ids and product barcodes are looked up ignoring case. UUIDs, ULIDs and location codes all allow this.
- **Workshop labels:**
  - Each label encodes an opaque payload, `MS1:<type>:<id>`, with no URL or IP address in it. Labels survive address changes and reveal nothing to an outside scanner app.
  - Labels print from a PC through the browser (O7).
- **VIN validation:**
  - 17 characters, with no I, O or Q.
  - A wrong check digit produces only a warning, because the check digit is mandatory only for North American VINs.
  - A duplicate VIN also produces a warning (spec §10.2).
- **Testing:**
  - ML Kit decoding is tested on image fixtures in CI.
  - Real phones, including a budget model, are checked by hand before every stable release ([release-process.md](release-process.md) §7).

## 15. Backup and restore (spec §14)

- **What a backup contains** (`apps/server/src/backups/`): `backups/motoservice-<UTC time>.tar.gz`, a gzipped tar archive.
  - Its first entry is `manifest.json`: format, app version, schema version, time, and each file's size and SHA-256.
  - Then `database.db`, an online copy through SQLite's backup API, made while the database stays in use.
  - Then `tls/` and `attachments/`, taken file by file as hard links, so that nothing is copied twice. A file the server replaces meanwhile stays in the backup as it was, since files there are only ever replaced by renaming (§9). A `*.tmp` file, still being written, stays out. A file with two names becomes two files, since a backup holds no links.
  - Tar rather than zip: no 4 GB limits, and the `tar` package the updater already uses reads it safely. Windows 11 opens it too.
  - The archive is readable by the service user alone (mode 0600), since it holds the CA's private key. It gets its name only once it is complete and on the disk, and it never replaces another.
  - The server's own files (the install ID, the feed token, the launcher's state) stay out.
- **Checking a backup:** it is unpacked into a scratch folder; only the manifest, the database and files under its folders may come out, never a link or a path outside. Unpacking stops at the first entry it refuses, and names it. Each file must match the manifest, with nothing extra. The database must suit the server's migrations (none newer, none changed since it shipped) and pass `PRAGMA integrity_check` and `foreign_key_check`. What is wrong with a backup is reported: at most 20 problems of at most 500 characters each, then a count of the rest, with each path cut short after 200 characters; what goes wrong on the server, such as a full disk, is an error.
- **When backups run** (`apps/server/src/backups/schedule.ts`):
  - Daily, from 03:00 on the workshop's clock (`workshops.timezone`; UTC until the setup sets it). The server looks a minute after it starts, then every ten minutes. The day's backup is due once the clock has struck 03:00 since the newest backup. So a server that was off at 03:00 makes it once it is back, and a new server makes its first one at once.
  - Before every migration, which is mandatory and done by the server at start-up (§8).
  - On demand.
  - Backups run one at a time. At start-up the server first removes what an interrupted one left in `backups/` (`.staging-*`, `.unpack-*`).
  - None is made on schedule before the setup is finished: such a backup holds only the default owner, no restore takes it, and the setup's restore page would list it.
  - Each new backup is checked before it gets its name. One that fails its check leaves nothing, the reason is logged, and the old backups stay.
  - A backup starts only with room on the disk for twice the data (the database, `tls/` and `attachments/`) and 512 MiB more: the archive and its check's unpacked copy at most, with room left for the database to grow and for an update to download.
  - When that room falls short, the backups the pruning would delete once the new one is made go first, the oldest first, as far as the room needs, but never the newest backup, which stays should the new one fail. When even all of them would not make the room, none goes. So a disk that holds the data and its retention keeps its backups coming, with fewer old ones where room is tight.
  - An old backup that can't be deleted stays, and is logged; the backup just made counts either way.
  - After a scheduled backup fails, the next try waits an hour, then twice as long each time, up to a day. Any backup that succeeds ends the wait, so a full disk or a damaged database is never retried every ten minutes.
  - A backup dated more than a minute ahead of the clock, as one made before the clock was set back is, stays, but counts toward neither the schedule nor the pruning; it is logged once.
  - A server told to stop lets a backup under way finish, within its grace of 8 s.
- **Retention:**
  - By default, the newest backup of each of the last 14 days that have one, and of each of the last 8 ISO weeks that have one, counted on the workshop's clock. Counting only days and weeks that have a backup, a server that was off for long never loses all of its backups at once.
  - Old backups are deleted only after a new one passes its check, so a failing disk never costs the good ones. Only files named as backups (`motoservice-<UTC time>.tar.gz`) count; anything else in `backups/` stays.
  - The pre-migration copies of the last 5 changes to the database stay, with those of any change still tentative (§9, Migrations). Those copies hold the database alone.
  - A second destination (a mounted USB drive, or an SMB/NFS share) can be configured, and the wizard strongly recommends it.
- **In the API and the web client** (`packages/api/src/modules/backups/`, Settings → Резервные копии):
  - `backups.manage` lets a user see the backups, make one now and download one. Only the owner holds it by default, since a backup holds all of the workshop's data and its CA key.
  - `GET /api/v1/backups` lists the backups, newest first, with the schedule, and the latest failure until a backup succeeds, with when the schedule tries again.
  - `POST /api/v1/backups` makes one now, after any backup under way, and answers once it has passed its check. A failure says why: `BACKUP_NO_SPACE`, `BACKUP_CHECK_FAILED` or `BACKUP_FAILED`. The details go to the server's log.
  - `GET /api/v1/backups/{name}/download` sends the archive to save. The name must be one the server made, so no path can reach out of `backups/`.
  - Making a backup on demand and downloading one are written to the audit log, with the user and the device.
- **Restore** (`apps/server/src/backups/restore.ts`, `POST /api/v1/backups/{name}/restore`):
  - `backups.restore` lets a user restore a backup, along with `backups.manage`. Only the owner holds it by default: the spec gives restores to an appointed person (§14). The user confirms with their own password: `WRONG_PASSWORD` otherwise, and `RATE_LIMITED` after 5 wrong ones in 15 minutes, per user and per device.
  - The slow part comes first, while the server still serves, so that the start that restores only renames files: the launcher gives a start 120 s, whatever the size of the backup. The server reads the backup's manifest, and answers `BACKUP_NO_SPACE` unless the disk has room for its files and 512 MiB more, since the server goes on writing meanwhile; a disk that fills all the same gets that answer too. Then it unpacks the backup into `backups/.unpack-*` and checks it. It answers `BACKUP_DAMAGED` when the backup fails its check, and `BACKUP_BEFORE_SETUP` for one made before the setup, which holds no workshop: restoring it would wipe the setup. A backup that a newer version of the server made gets `BACKUP_TOO_NEW` before it is unpacked, from its manifest's schema version: the server can't open its database, and an update would. Either way nothing stays.
  - Unpacking takes out only the files the manifest lists, each once and at its size, and the folders that hold them. The server made room for those, so a backup made to fill the disk, with bytes or with files, is refused at the first entry its manifest doesn't account for. A manifest takes at most 64 MiB, which lists about half a million files, since the server reads it whole.
  - `JSON.parse` builds all of a manifest at once, a value for each element: the 22 million empty objects that 64 MiB can hold take about 1.4 GB. So a manifest with more objects and arrays, or more commas, outside its strings than one of its length can hold is refused before it is parsed, in about 0.4 s for 64 MiB. Each file takes about 100 characters, with one object, three commas and its 64-character SHA-256; the limits allow one object or array for every 32 characters, and one comma for every 16. Its files are then checked one by one, and the first wrong one is named. A path takes at most 1,024 characters, and the version that made the backup at most 100.
  - Then it writes the unpacked files through to the disk, before any of them can take a name the server opens. It records the request in `restore.json` in the data folder, naming the unpacked folder, and makes no more backups; one asked for meanwhile is turned away. It answers 202 and restarts through the launcher (exit code 75), once the answer is out. It restarts at once if the client has gone by then, and within 10 s in any case. The request goes to the audit log of the database it replaces.
  - The restore runs at the next start, before the database opens, so nothing has it open and no backup runs.
  - What it replaces moves to `backups/replaced-<time>/`: the database with its WAL, `tls/`, `attachments/`, and the record of database changes with their copies (§8). The record and the copies belong to the replaced database; left in place, they could make the next start put an old copy back over the restored one. The newest 3 such folders stay; older ones go once a restore is done.
  - `restore.json` is the restore's journal. Before any file moves, it lists what is to be set aside and what is to come in, and each move is a rename made durable, so a start cut short, by a crash or a power loss, goes on from where it stopped. Should a move fail, what moved goes back. What can't go back is named in the log, and the record stays, so each start tries again rather than run on half the backup.
  - The server then opens the restored database, and migrates it if it is older, as at any start (§8).
  - Before anything is served, the restored database learns what its backup can't know, in one transaction that a start cut short runs again without doing anything twice, and which is folded into the database file before the server goes on, where a power loss can't take it back:
    - Everyone is signed out and the unused pairing codes expire, so everyone signs in again.
    - Devices revoked and users deactivated since the backup was made lose their access again: a restore never gives a lost phone back its access. The start reads them from the replaced database in `backups/replaced-<time>/`, so one revoked after the request counts too.
    - The device that asked stays paired, should the backup not know it, so that whoever restores is never left without a device to sign in on. Any other device paired since is unknown to the restored data, and pairs again.
    - `backup.restored` goes to its audit log, with the user and the device who asked.
  - The record of the restore stays until the version that finished it is current. The restart starts an update staged meanwhile, as a trial, and that trial may be what carries out the restore. Should it never get ready, the next start undoes its migration (ADR 0002). That puts back the restored database as the backup had it, and that start finishes the restore again.
  - `GET /api/v1/backups` says what came of the latest restore (`lastRestore`): restored, or failed. The details go to the server's log.
  - In Settings → Резервные копии, a user who may restore gets a button by each backup. Its dialog says what the restore takes away and asks for the user's password. While the server unpacks and checks the backup, which takes minutes for a large one, the dialog says so. A refusal says why and keeps the password, unless it was wrong; a backup gone meanwhile (`NOT_FOUND`) also reads the list again, and an ended session is left to the sign-in dialog. Once the server has taken the request, or answers `CONFLICT` because a restore is under way already, the dialog says it is restoring and restarting, and asks every 2 s whether the server is back: signed out, or with a `lastRestore` newer than the one the list gave at that moment, since the page may read the list again meanwhile. Then it opens the page again, so that nothing of the replaced data stays in the browser; with the backup's data, the user signs in again. After 5 minutes it says the server is taking longer than usual, and offers to open the page again: a server may never come back, or may keep a finished restore's record a while and answer `CONFLICT`. The page says what came of the latest restore.
- **Safe mode** (#75):
  - A start that finds the database damaged starts in safe mode: `PRAGMA integrity_check` or `foreign_key_check` fails, or SQLite finds the file damaged or no database at all (`SQLITE_CORRUPT`, `SQLITE_NOTADB`; `DatabaseDamagedError` in `apps/server/src/database/open.ts`). Only the current version does: a trial of an update fails instead, and the launcher starts the current version in its place, which may then start in safe mode itself. Each start checks the database before it migrates it, so that a trial never records a change on a damaged one. A copy that a start must put back for an update that never got ready counts as the database: damaged, it starts the current version in safe mode too (ADR 0002).
  - The server never opens the damaged file again. It serves an empty database in memory in its place, so that nothing it does reaches the workshop's files, and it makes no backup, on schedule or on demand.
  - Nor does it update itself: an update would find the same damage and fail to start, and the launcher never tries a version that failed again, not even once a restore brought the data back (§8). That still befalls an update whose trial meets the damage first: the current version starts in its place, in safe mode, and the server skips that release.
  - Every route under `/api/` answers 503 `SAFE_MODE`, before any access check, but `GET /api/v1/meta`, `GET /api/v1/setup` and `GET /api/v1/setup/backups`, and, to a browser, signing in, the session, signing out and the routes that restore a backup (`servedInSafeMode`). A request with either of the app's headers counts as the app's and gets `SAFE_MODE` there too: a phone would read `DEVICE_NOT_PAIRED` from the empty database as its pairing revoked, and a user a refused sign-in as a wrong password. The web UI and the app download stay. `GET /api/v1/setup` says `safeMode: true`. The app says so at sign-in, and keeps its pairing.
  - **The empty database** is set up as a new server's is (§6, First run), with the owner `admin` and the password `admin`, which the journal names at every start: whoever signs in with them from a browser may restore a backup. The owner's own password is in the damaged database.
  - Every browser gets the safe-mode sign-in page, which says so, then, signed in as admin, the restore page (`apps/web/src/setup/restore-at-setup.tsx`): what happened, and the backups in `backups/` or a backup file from the PC. The copy on the server may be damaged along with the database, and the owner may have kept a download of it: the page uploads that file first, as on a replacement server (below). `POST /api/v1/setup/restore` takes the choice, and checks the backup as the restore screen's request does, with the same refusals. The PC gets a device cookie, which the restored data pairs under the name its browser gives it (§7.3), and the server restarts and restores as above. The page waits for the server as the dialog does, then opens again: the PC signs in with an account of the backup's. A page left open on another PC asks every 5 s whether the server is still in safe mode, and opens again once it isn't.
  - What the restore replaces, the damaged database among it, stays in `backups/replaced-<time>/`. Revoked devices and deactivated users carry over from it when it can still be read, which the start does without changing it, and not otherwise. Should the restored database be damaged too, the start gives the restore up: it says it failed (`lastRestore`) and forgets it, so that another backup can be restored. A page that waited for that restore, on the backups screen too, opens again on the safe-mode page.
- **Restoring onto a replacement server:**
  - A server that waits for its setup restores a backup in place of the setup, through the same routes: `GET /api/v1/setup/backups` lists the backups in `backups/` with the latest restore, and `POST /api/v1/setup/restore` restores one, for the owner signed in as admin (`backups.restore`). Once the server is set up, both answer `ALREADY_SET_UP`.
  - The list is public, as the setup state is: the names, sizes and times of the backups and of the latest restore, nothing of what they hold. A session would guard nothing, since anyone may sign in as admin meanwhile. And the page that asked for a restore waits on the list with the device cookie the restore gave it, which the server doesn't know should the restore fail.
  - A setup and a restore in its place are made one at a time: while one is under way, the other gets `SETUP_IN_PROGRESS`, and so does a setup once a restore is taken, as the restart would replace it. A second restore gets `SETUP_IN_PROGRESS` while the first backup is being checked, since that one may yet be refused, and `CONFLICT` once it is taken, as on the backups screen: the page then waits for the restart.
  - The restore page takes the backup file from the PC (`POST /api/v1/setup/backups`, `apps/server/src/backups/receive.ts`):
    - The body is the file, as `application/gzip`, with its size in `Content-Length`. The header `x-motoservice-setup-code`, which servers before #93 took, is ignored.
    - The route reads the file as it arrives, with no body limit. The server first checks that the disk has room for the file and the margin, then writes it into `backups/.upload-*/`, which a start removes should it be cut short. An upload that sends nothing for two minutes, as from a PC gone without a word, is given up, and what arrived of it removed.
    - The browser reads the answer only once it has sent the whole file: closing the connection to stop it would lose the answer, as the reset that follows may discard it. So whatever the answer, the server reads the rest of the file and drops it, which Node does by itself only for a request nobody started reading, such as one the access check refuses.
    - Behind the backups' lock, the server checks the file as a restore would (`BACKUP_DAMAGED`, `BACKUP_BEFORE_SETUP`, `BACKUP_TOO_NEW`, `BACKUP_NO_SPACE`). Then it names the backup as the server that made it did, from its manifest's time, so that the list shows it.
    - A backup of that name there already stays when it is the same file, and the copy that arrived replaces it when it fails its check: a failing disk may have damaged the copy on the server. Another that passes its check keeps its name, and the upload gets `BACKUP_EXISTS`.
    - The page shows how much of the file is sent, then that the server checks it, then asks for the restore. Should the restore be refused, the backup is on the server from then on, and the page chooses it there rather than send the file again. While it sends the file and asks for the restore, the way back to the setup stays closed: the restore would go on without the page.
  - The file can also be copied onto the new server: into `/var/lib/motoservice/backups/`, under the name the old server gave it, since the server lists only such names, and readable by the service user: `sudo install -o motoservice -g motoservice -m 600 <file> /var/lib/motoservice/backups/`.
  - The setup offers the restore. The restore page offers the file from the PC when it finds no backup, and says where the file could be copied instead. Should a restore fail as the server restarts, the setup says so when the owner signs in as admin again.
  - The restore brings back the old server's `tls/`, and with it its CA: PCs and phones that trusted the old server trust the new one, which makes its certificate for its own addresses (§7). A PC that installed the new server's CA to restore it installs the old one from the bootstrap page.
- **Testing:** CI runs a backup → restore → integrity-check round trip on every PR (`apps/server/src/backups/backups.test.ts`, on Linux and Windows). It also cuts a restore short with a power loss after each of its moves, and undoes the trial update that carried one out. End-to-end tests restore a backup through the API and through the screen, on a server that restarts (`e2e/tests/restore.spec.ts`), and signed in as admin on a server whose database file they overwrite, which starts in safe mode, and on one whose data folder holds only another server's backup (`e2e/tests/safe-mode.spec.ts`). They also upload a backup a PC downloaded: onto a server with an empty data folder, and in safe mode in place of a damaged copy on the server. A test walks every route in safe mode (`packages/api/src/safe-mode.test.ts`).

## 16. Repository layout and commands

```
apps/server/          runnable server: composition root, host layer, updater, static web assets
apps/web/             React PWA client for PCs
apps/launcher/        tiny dependency-free launcher: start, readiness check, rollback
apps/android/         Gradle project: the MotoService Android app (Kotlin)
packages/api/         REST routes, use cases, platform services
packages/domain/      pure business rules, the permission catalog and the role presets, login and time zone rules
packages/db/          Drizzle schema, migrations, and the helpers for transactions, idempotency and the audit log
packages/contracts/   zod schemas + generated openapi.json
packages/ui/          design-system components and theme
packages/i18n/        Russian message catalog and formatters (web)
packaging/linux/      install.sh, systemd unit (Dockerfile later)
e2e/                  Playwright: the web client against a built server
test-fixtures/        databases per released schema (upgrade tests), barcode images
docs/                 English documentation: spec, architecture, ADRs, module docs
.github/workflows/    ci, canary, promote, rollout
```

**Commands that Phase 0 must provide** (the scaffold implements this contract):

| Command | Purpose |
|---|---|
| `pnpm dev` | server in watch mode (HTTPS with a development CA, which an emulator or phone can pair with) + the Vite dev server on http://localhost:5173, which passes `/api` to it |
| `pnpm build` | build the web client (the TypeScript packages and the server run from source) |
| `pnpm lint` / `pnpm typecheck` | ESLint / `tsc -b` |
| `pnpm test` | unit + integration tests (Vitest) |
| `pnpm --filter <package> test <pattern>` | a single package or test file (no `--` before the pattern) |
| `pnpm test:e2e` | Playwright against a built server |
| `pnpm db:generate` | generate a new migration from the Drizzle schema |
| `pnpm api:generate` | export `openapi.json` from the routes and regenerate the TypeScript and Kotlin clients |
| `pnpm bundle` | the Linux server bundle in `dist/bundle/` (Node runtime + server + web assets, and the APK when `MOTOSERVICE_APK_DIR` names a release build; later the addon) and the launcher in `dist/launcher/` |
| `pnpm package:linux` | the release tarball `dist/motoservice-<version>-<platform>.tar.gz`: `install.sh`, the systemd unit, the launcher and the bundle, for `MOTOSERVICE_PLATFORM` (`linux-x64` by default, or `linux-arm64`) |
| `./gradlew test` (in `apps/android`; `gradlew.bat` on Windows) | Android unit tests |
| `./gradlew connectedCheck` | instrumented tests on a running emulator or device |
| `./gradlew assembleDebug` | a debug APK |
| `./gradlew :buildSrc:test` | the build logic's tests: the app's licence notices |

## 17. Deviations from the spec

| Spec | Self-hosted edition |
|---|---|
| Supabase Auth | Local accounts, scrypt, server sessions, paired-device credentials |
| AUTH-005: secure creation of the first owner | A new server makes the owner `admin` / `admin`, whose password must be changed at the first sign-in; until then anyone who reaches the server can take it over (owner decision, 2027-01-01; §6, First run) |
| PostgreSQL + RLS | SQLite; permissions enforced in the server plus DB constraints and triggers |
| `numeric/decimal` money | INTEGER minor units |
| `timestamptz` | INTEGER epoch milliseconds, UTC, set by the server |
| Supabase Storage (private) | Attachments on the server, served only through the authenticated API |
| Vercel hosting; dev/staging/production | Server on the workshop's Linux machine; development, canary channel, stable channel |
| Provider backups | Built-in scheduled and pre-migration backups, a second destination, a restore screen |
| HTTPS over the internet | HTTPS on the LAN with a workshop-local CA; no internet exposure |
| Android via a browser (§7) | A native Android app on the workshop LAN |
| No native apps in v1 (§1.3) | A native Android app for the mobile workspace (owner decision, 2026-12-29) |
| PDF generation (WO-012) | Browser print, with «Сохранить как PDF» |
| RLS tests | Permission-matrix and route-declaration tests |
| Cloud data jurisdiction | Data stays on the workshop's server; personal-data rules still apply to the workshop as data operator, including where backups go |
| AUTH-007 (sessions) at P2 | Device and session revocation in R1 |
| §19 Q14 (barcodes and Android camera scanning) open | Answered: yes, in the native app (§14) |
| §19 Q12 (offline mode) open | Still no offline mode; the app only queues uploads and postings for retry |

## 18. Future paths (not built now)

- **Windows server package:** an installer, a service wrapper and Windows paths in the host layer. The code stays portable because development and CI already run it on Windows.
- **Docker image** for Linux and NAS boxes (O9). The image is updated by pulling a new tag, and the server still makes the pre-migration backup at start-up.
- **App stores** (Google Play, RuStore) as an extra channel for the app (O4).
- **Offline work in the app** beyond the upload queue.
- **iOS app:** not planned.
- **One server for several locations of one business:** `workshop_id` on every business table keeps this possible. It would need access between sites (VPN) and a workshop switcher in the UI.
- **Public-domain certificates:** they would remove the CA install on PCs, but require DNS infrastructure we run.
- **Remote access:** reaching the server from outside the workshop through a VPN.
- **Our own update host** (the `https` feed) with per-installation tokens, so a decommissioned server can be cut off on its own.
- **Hosted backend:** the Drizzle schema and the domain and use-case layers are portable, and SQLite-specific parts stay inside `packages/db`.

## 19. Decisions and open questions

**Owner decisions (2026-12-29)**
- The server runs on Linux. Windows is a client and development platform only (§2.1).
- Phones get a native Android app (§2.2), with Android 8.0 as the minimum.
- The repository is public, under AGPL-3.0-only, with its history as it is (2026-12-30; it was private until then).
- Plan for several customer workshops, each with its own server.
- The prototype and canary test server runs on the Ladoga staging host, `ladoga-staging` (release-process §3).
- Merging: the lead agent squash-merges once CI is green and a reviewer pass's findings are fixed. The owner tests canaries on the test server and decides stable promotions.
- Production servers are our prepared Ubuntu Server image (O11). They update themselves from this repository's public Releases (O3).
- Until the stable channel works, or whenever it falls behind, production servers are upgraded by hand with `install.sh` (2026-12-30).

**Open questions**

| # | Question | Default until decided |
|---|---|---|
| O1 | Which app flows ship in R1? | Pairing, sign-in, my work orders, status changes, comments, photos, scanning work-order tags and VIN labels; product scanning arrives with R2 |
| O2 | Who receives updates: one workshop, or several customers? | **Decided:** several customers, each with its own server. Staged rollouts follow from this |
| O3 | Customer update feed | **Decided (2026-12-30):** the repository is public, so every server reads its Releases anonymously through the same `github` feed, and no image carries a token. Before that, the plan was one read-only token in every image, which could also read the source |
| O4 | Distribute the app through Google Play or RuStore too? | No: the APK comes from GitHub Releases and from the workshop server |
| O5 | Encryption at rest | Off; recommend LUKS full-disk encryption on the server |
| O6 | Linux distributions, architectures and reference hardware | Ubuntu LTS and Debian stable, x64; an x64 mini PC with an SSD as the reference box. linux-arm64 builds and passes CI (ADR 0003); shipping it waits for the owner (#107) |
| O7 | Label printing: A4 sticker sheets or a dedicated label printer? | A4 sticker sheets through the browser print dialog |
| O8 | Access from outside the workshop? | None; LAN only |
| O9 | A Docker image for Linux and NAS boxes? | After R1, optional, alongside `install.sh` |
| O10 | Minimum Android version | **Decided:** Android 8.0 (API 26) |
| O11 | Who installs the server: a vendor-prepared appliance, or the owner on their own Linux machine? | **Decided:** we ship a prepared Ubuntu Server image; `install.sh` builds it and sets up the test server |
| O12 | Spec §19 product questions | Still open except Q14; nothing is hardcoded that depends on them |
| O13 | The Android application ID and the vendor domain behind it | Provisional: `ru.motoservice.crm`. A different ID is a different app, so it must be final before the first install outside our own test phones |
| O14 | How does the owner of a production image get its setup code? Nobody runs `install.sh` on that box (§6, Production image) | **Decided (2027-01-01):** there is no setup code. A new server makes the owner `admin` / `admin`, who must choose a password at the first sign-in (§6, First run) |
