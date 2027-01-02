# MotoService CRM

[![ci](https://github.com/OArus89/CRM/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/OArus89/CRM/actions/workflows/ci.yml)

MotoService runs a small motorcycle and powersports workshop of 2–5 people: work orders, the service history of every vehicle, parts stock, sales and seasonal storage. It runs on a server inside the workshop, with no cloud.

> **Status: early development.** Phase 0, the walking skeleton, is under way. Nothing here is ready for a workshop yet: the server installs, serves a status page and updates itself, and the CRM features come next. The [R0 milestone](https://github.com/OArus89/CRM/milestone/1) tracks the current work.

## What it covers

All seven business lines of a workshop are in the data model and the navigation from the start, though their features ship release by release:

- repair, maintenance, tuning and tire service, as work orders with a proposed, an approved and an actual total;
- parts sales and stock, where the balance comes from posted stock movements;
- vehicle sales;
- seasonal storage, with locations, dates and handover records.

Every job, part and storage period links to the vehicle, so each motorcycle gets a digital service history. Payments stay separate from documents: a closed work order isn't a paid one, and the debt shows on its own.

The user interface is in Russian, with prices in rubles by default.

## How it runs

This is the design. Phase 0 builds its foundation: the server, its installer and updates, and skeletons of both clients.

```
Windows PCs: Chrome or Edge ──┐
                              ├── HTTPS on the workshop LAN ──> Linux server (systemd)
Android phones: native app ───┘                                  SQLite, files, backups
                                                                       │
                                     signed updates from GitHub Releases
```

- **Server:** a headless Linux service (x64, systemd) on the workshop LAN. It holds all the data and is never exposed to the internet. Node.js ships inside each release, so the machine needs nothing else.
- **PCs:** the full CRM in Chrome or Edge, installable as an app (PWA), with USB barcode scanners and browser printing.
- **Phones:** a native Android app (8.0 or newer) for the mobile workspace: work orders, photos, and scanning barcodes, workshop QR labels and VIN labels. It is a skeleton so far.
- **Security:** HTTPS through a certificate authority that the server creates for its workshop. Every PC and phone is paired as a device, and the server checks a permission on every request.
- **Updates:** the server updates itself from this repository's GitHub Releases through Ed25519-signed channel manifests, and rolls back an update that fails to start. Every merge to `main` publishes a canary; stable releases are canaries that passed testing on the test server.

## Repository

| Path | What it holds |
|---|---|
| `apps/server` | the Fastify server: REST API under `/api/v1`, the web client, TLS, the self-updater |
| `apps/web` | the React web client |
| `apps/android` | the Kotlin and Jetpack Compose app |
| `apps/launcher` | the small process systemd starts, which runs the current version and rolls back a failed update |
| `packages/domain` | the business rules, as pure TypeScript |
| `packages/api`, `packages/contracts` | use cases, zod schemas and the generated `openapi.json` |
| `packaging` | the Linux release bundle, `install.sh` and the systemd unit |
| `docs` | architecture, release process and the agent workflow |

## Development

TypeScript work needs [pnpm](https://pnpm.io) and nothing else: pnpm downloads the Node.js version the server ships with. npm and npx don't work in this repository.

```sh
pnpm install      # also enables the git hooks in .githooks/
pnpm dev          # the server on https://localhost:8443, the web client on http://localhost:5173
pnpm lint         # ESLint and the language check
pnpm typecheck
pnpm test         # Vitest across the workspace
pnpm build        # the web client, which the server then serves
pnpm test:e2e     # Playwright, after pnpm build
pnpm package:linux  # the release tarball in dist/
```

The Android app builds with the Gradle wrapper, JDK 21 and the Android SDK:

```sh
cd apps/android
./gradlew lint testDebugUnitTest assembleDebug ktlintCheck detekt :buildSrc:test releaseThirdPartyNotices
```

The UI text lives only in the string catalogs: `packages/i18n` for the web client and `strings.xml` for the app. Code, comments and documentation are in English.

## Installing

There are only canary builds so far, and they aren't meant for a working workshop. To try one on a test machine running Ubuntu 24.04 LTS:

```sh
tar -xzf motoservice-<version>-linux-x64.tar.gz
cd motoservice-<version>-linux-x64
sudo ./install.sh --channel canary
```

Then install the workshop certificate on each PC from the server's page on port 8088, and open the CRM on port 8443. `./install.sh --help` lists the options. Running it again with a newer tarball upgrades the server, and rolls back if the new version doesn't start.

## Documentation

- [Architecture](docs/architecture.md): the platform decisions, the stack, the data and security model, TLS and pairing, updates.
- [Release process](docs/release-process.md): Git workflow, CI, canary and stable channels, signing keys.
- [Agent workflow](docs/agent-workflow.md): how AI coding agents build the product under the owner's direction, and the build order.
- [Product specification](docs/spec/README.md), in English: the source of truth for business rules, one file per module. Its [Russian original](docs/spec/source/motoservice-prd-technical-spec-v1.md) is frozen, and wins if the two ever disagree.

## Contributing and security

See [CONTRIBUTING.md](CONTRIBUTING.md). Please report vulnerabilities privately, as [SECURITY.md](SECURITY.md) describes, not in public issues.

## License

Copyright © 2026 the MotoService CRM contributors.

MotoService CRM is free software under the [GNU Affero General Public License v3.0 only](LICENSE) (AGPL-3.0-only). You may run, study, change and share it. If you distribute a changed version, or let others use one over a network, you must offer them its source under the same license.
