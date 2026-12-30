# 0001. The SQLite driver: better-sqlite3

- **Status:** accepted
- **Date:** 2026-12-30
- **Issue:** #8, Phase 0 spikes (agent-workflow §7, step 6)

## Context

Architecture §4 chose better-sqlite3, and asked Phase 0 to evaluate the built-in `node:sqlite` too. The server needs these from the driver:

- **Synchronous transactions:** each mutation is one transaction with no `await` inside (CLAUDE.md, Server operations).
- **SQLite features:** WAL, the online backup API (architecture §9) and user-defined functions.
- **Drizzle:** a driver that keeps transactions synchronous.
- **Packaging:** the server bundle carries its own Node runtime for linux-x64, and linux-arm64 after its spike (O6). Development and the TypeScript tests also run on Windows.

## Findings

Checked with Node 26.15.1, the bundle's runtime, in December 2026:

| | better-sqlite3 13.2.0 | `node:sqlite` |
|---|---|---|
| Status | Stable and widely used | Stability 1.2, release candidate, since Node 25.7 |
| SQLite | 3.54.1, built into the addon | 3.54.1, built into Node |
| Native code | Prebuilt N-API binaries inside the npm package: linux-x64 and linux-arm64 (glibc and musl), win32-x64 and win32-arm64, macOS. No install script and no compiler | None |
| In the bundle | Adds the linux-x64 binary, 2.3 MB | Adds nothing |
| Transactions | `db.transaction()`, nested through savepoints | No helper: `BEGIN` and `COMMIT` by hand, or through Drizzle |
| Online backup | `db.backup()` | `backup()` |
| Drizzle | A synchronous driver in 0.45 (stable) and in 1.0 | A synchronous driver only in 1.0, still a release candidate (1.0.0-rc.6) |

**Benchmark** (Windows 11, x64, Node 26.15.1):
- Setup: a file database in WAL mode with `synchronous = NORMAL`, a table shaped like a document line, the best of three runs.
- Transactions run as `BEGIN IMMEDIATE`, as the server will run them.

| Workload | better-sqlite3 | `node:sqlite` | Ratio |
|---|---|---|---|
| Insert 100,000 rows in one transaction | 231 ms | 197 ms | 0.85 |
| 2,000 mutations, each a read, a versioned update and an audit row in its own transaction | 58 ms | 47 ms | 0.81 |
| 100,000 reads of one row by key | 344 ms | 926 ms | 2.69 |
| 2,000 pages of 100 rows through an index | 96 ms | 144 ms | 1.50 |
| Reading all 100,000 rows, three times | 118 ms | 270 ms | 2.29 |
| Online backup of the database | 25 ms | 29 ms | 1.18 |

- `node:sqlite` writes about 15–20% faster, and better-sqlite3 reads 1.5 to 2.7 times faster.
- Both are far faster than a workshop needs: one read by key takes 3 to 9 µs.
- Linux wasn't measured: the decision rests on maturity first, and the speed gap only confirms it.

## Decision

Keep better-sqlite3:
- **Maturity:** better-sqlite3 and its Drizzle driver are both stable. `node:sqlite` and its Drizzle driver are both release candidates.
- **Speed:** a CRM mostly reads, and better-sqlite3 reads faster.
- **No build step:** its one old cost, compiling a native addon for each platform and Node version, is gone. The package carries prebuilt binaries for every platform we build or develop on, and runs no install script.

## Consequences

- **`packages/db`:** it opens the database with better-sqlite3, through Drizzle's better-sqlite3 driver. The driver stays inside that package.
- **The server bundle:**
  - esbuild bundles better-sqlite3's JavaScript into `main.mjs` through the package's entry point for the bundle's platform, `better-sqlite3/linux-x64` (later `linux-arm64`), which loads its binary by a fixed path. esbuild copies that binary beside `main.mjs`, and the build adds the package's licence.
  - *Amended with #20:* the first plan kept better-sqlite3 out of the bundled JavaScript and shipped the package's `lib/` and `package.json` beside the binary. The platform entry point made that unnecessary.
  - The bundle test and the package job must open a database, so that a release without the binary fails CI.
- **Supply chain:** the binaries are native code from the package's publisher. The lockfile pins the package's integrity hash, as it does for every dependency.
- **Revisiting:** look at `node:sqlite` again once it reaches Stability 2 and Drizzle 1.0 is final. Both drivers are synchronous, so a switch touches only `packages/db` and the bundle.
