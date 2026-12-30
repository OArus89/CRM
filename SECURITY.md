# Security policy

## Reporting a vulnerability

Please don't open a public issue for a security problem. Report it privately through GitHub instead: on this repository's **Security** tab, choose **Report a vulnerability**.

Say what you found, how to reproduce it, and which version it affects. The server's status page and `GET /api/v1/meta` show its version.

## Supported versions

MotoService is in early development. Fixes go into the next canary, and into the next stable release once there is one. Older releases get no fixes.

## Scope

The design puts the server on a private workshop LAN, never on the internet ([architecture](docs/architecture.md) §7, §12). Reports of particular interest:

- reading data or files without a paired device and a user session, or beyond a user's permissions;
- a server that installs an update its channel key didn't sign, or an app that accepts a server certificate from outside its pinned workshop CA;
- a secret in this repository, its history or its release files.
