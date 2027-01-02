# 0003. linux-arm64 builds

- **Status:** accepted
- **Date:** 2027-01-02
- **Issue:** #8, Phase 0 spikes (agent-workflow §7, step 6). Open decision O6

## Context

The server ships for linux-x64 (architecture D8). O6 left linux-arm64 until a Phase 0 spike had shown two things: whether a release runs on an arm64 machine, such as a Raspberry Pi 5 or an arm64 mini PC, and what building and testing one costs.

Four parts of a release depend on the platform:
- **The Node runtime:** Node's official build, pinned by SHA-256 in `packaging/node-runtime.json`.
- **better-sqlite3's binary:** prebuilt in the npm package, and picked through the package's entry point for the platform (ADR 0001).
- **`install.sh`:** it refused any machine but x86-64, and installed `libatomic1:amd64`.
- **The self-updater:** it takes the tarball for `linux-${process.arch}` from a channel manifest.

Everything else is the same on both platforms: the server's JavaScript, the web client, the migrations, the launcher and the app.

## Findings

Checked in January 2027, with Node 26.15.1 and better-sqlite3 13.2.0:

- **Building:** any machine builds either platform. `MOTOSERVICE_PLATFORM=linux-arm64 pnpm package:linux` built an arm64 release on the Windows development PC, and its Node runtime and better-sqlite3 binary are aarch64 ELF files.
  - node-runtime.json already pinned the arm64 runtime.
  - better-sqlite3 carries the arm64 binary.
  - The server already chose its tarball by `process.arch`.
- **Size:** without the app, the tarball is 55.4 MB for arm64 and 55.9 MB for x64.
- **libatomic:** Node's arm64 build needs `libatomic.so.1`, like the x64 one.
- **What had to change:** the bundle build, `install.sh` and the test scripts, which all named linux-x64 outright. No server code changed.
- **CI:** GitHub's `ubuntu-24.04-arm` runners, free for public repositories, ran the TypeScript tests, the install test and the update path, as the x64 runners do, and passed:

| Job | linux-arm64 | linux-x64 |
|---|---|---|
| TypeScript tests: 71 files, among them a bundle built for the machine that opens a database | 47 s | 57 s |
| Install, upgrade, rollback and stop on systemd: 105 checks, among them `install.sh` installing libatomic1 | 2 min 4 s | 2 min 32 s |
| Self-update through a signed local feed, and going back from a release that never gets ready | 2 min 18 s | 2 min 20 s |

- **Not checked:**
  - a real arm64 box;
  - speed on a small board;
  - storage on an SD card, which is a poor place for a database.

## Decision

- **Build and test both platforms:**
  - `MOTOSERVICE_PLATFORM` picks a bundle's platform; linux-x64 stays the default.
  - CI runs the TypeScript tests, the install test and the update path on arm64 runners as well as on x64 ones, so a change that breaks arm64 fails CI.
- **Releases stay linux-x64 for now:**
  - Shipping arm64 tarballs is the owner's call (O6), tracked in #107.
  - The canary and stable pipelines would then build, test, sign and publish a second tarball.
  - `promote.yml` and `rollout.yml` name the `stable` environment, so that change needs the owner's approval before it merges.

## Consequences

- **`install.sh`:**
  - It reads the release's platform from `bundle.json`, without the release's Node runtime, which runs on no other platform.
  - It compares the platform with the system's architecture, as dpkg gives it, rather than the kernel's. A Raspberry Pi can run a 32-bit system on a 64-bit kernel, and `install.sh` refuses that, saying a 64-bit system is needed.
  - It installs libatomic1 for the release's architecture.
- **The test scripts:** `make-feed.sh` and `test-update.sh` take the platform from the release, and `test-install.sh` takes libatomic's architecture from the machine.
- **CI:** three jobs run on arm64 runners, in parallel with the x64 ones.
- **Hardware:** the reference box stays an x64 mini PC with an SSD (O6).
- **Updates on arm64:** until releases ship arm64 (#107), the channel manifests list only linux-x64. An arm64 server installed from a local build logs that a release has no linux-arm64 build, and doesn't update itself.
