# 9.1. Authentication and users

Spec §9.1 (original: [`source/motoservice-prd-technical-spec-v1.md`](../source/motoservice-prd-technical-spec-v1.md)). Priorities as defined in [§9](README.md).

| ID | Requirement | Priority |
|---|---|---|
| AUTH-001 | Secure sign-in and sign-out | P0 |
| AUTH-002 | The owner creates/invites staff members | P0 |
| AUTH-003 | Deactivating a user without deleting the history | P0 |
| AUTH-004 | Server-side checks of roles and permissions | P0 |
| AUTH-005 | Secure creation of the first owner; public registration is turned off | P0 |
| AUTH-006 | Password recovery | P1 |
| AUTH-007 | Viewing and revoking active sessions | P2 |

> **This edition:** `AUTH-002`: no invitations, since the server has no email and no internet: the owner creates the account, with a login and a temporary password that the user changes at their first sign-in, see [users](../../modules/users.md) and [architecture](../../architecture.md) §17.

> **This edition:** `AUTH-005`: a new server makes the owner `admin` / `admin`, whose password must be changed at the first sign-in (owner decision, 2027-01-01), see [architecture](../../architecture.md) §17.

> **This edition:** `AUTH-006`: a reset by the owner, who sets a new temporary password, since there is no email to recover one by; the lost password of the only owner needs a command on the server, see [users](../../modules/users.md) (decision 2) and [architecture](../../architecture.md) §17.

> **This edition:** `AUTH-007`: device and session revocation in R1, see [architecture](../../architecture.md) §17.
