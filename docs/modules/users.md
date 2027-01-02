# Users

The feature spec for spec §9.1 ([spec/modules/auth.md](../spec/modules/auth.md)) in release R1, with the users and permission sets of spec §2. Agent-workflow §3 says what a feature spec covers; the owner may revise any choice here, and the PR that changes one updates this file.

Where the choice is the owner's, the rule here is the recommended default, marked "(decision N)". [Decisions for the owner](#decisions-for-the-owner) lists them with their options.

[Work orders](work-orders.md) (draft PR #132) assign a responsible person and performers, and show mechanics their own orders. But a server holds only the owner its setup made, so nobody can create a mechanic. This module lets the owner add staff, give them permission sets, reset their passwords and deactivate them. The build order puts it in R0 (agent-workflow §7, Phase 1), and spec §16 in R1.

## Scope

| ID | Requirement | Priority | In R1 |
|---|---|---|---|
| AUTH-001 | Secure sign-in and sign-out | P0 | Built in R0. This module adds changing one's own password, and the change a temporary password forces |
| AUTH-002 | The owner creates/invites staff members | P0 | Yes: the owner creates the account, with a login and a temporary password. No invitations: the server has no email and no internet |
| AUTH-003 | Deactivating a user without deleting the history | P0 | Yes, with reactivation |
| AUTH-004 | Server-side checks of roles and permissions | P0 | Built in R0: the route guard and `permissionsOf`. This module gives users their permission sets |
| AUTH-005 | Secure creation of the first owner; public registration is turned off | P0 | Built in R0 (`admin` / `admin`, architecture §17). This module keeps the workshop from losing its last owner |
| AUTH-006 | Password recovery | P1 | Yes, as a reset: the owner sets a new temporary password. The lost password of the only owner: decision 2 |
| AUTH-007 | Viewing and revoking active sessions | P2 | Devices since R0 (architecture §17). This module lists a user's sessions on their card, and ends one |

Spec §2 also asks for:
- **One or more permission sets per user:** the presets, and sets the workshop makes (decision 1).
- **Deactivation that blocks new sessions and keeps the history:** yes, and it ends the current ones at once (architecture §10).
- **Permission changes in the audit log:** yes.

## What exists

**R0 built, and this module reuses:**
- The tables of migration 0002: `users`, `permission_sets` (a preset, or a named set the workshop made), `permission_set_permissions`, `user_permission_sets`, `devices` and `sessions`; and `users.must_change_password` (migration 0005).
- In `packages/domain`: `normalizeLogin`, `isValidLogin`, `PASSWORD_MIN_LENGTH`, `PASSWORD_MAX_LENGTH` and `NAME_MAX_LENGTH` (`accounts.ts`); the permission catalog, `users.manage` and the presets (`permissions.ts`).
- scrypt hashing: `hashPassword` and `verifyPassword` (`packages/api/src/platform/auth/secrets.ts`).
- `authenticate`, which reads the user's status and `permissionsOf` at every request. So a deactivated user's sessions stop at their next request, and new sets apply at the next request.
- Signing in, which refuses a deactivated user as a wrong password, and its `GuessThrottle`.
- The route guard's 403 `PASSWORD_CHANGE_REQUIRED` for a user with `must_change_password`, outside the routes `servedBeforePasswordChange`.
- `recordAudit`, `postOnce`, and the restore's carry-over of deactivated users (`packages/api/src/modules/backups/restore.ts`).

**This module adds:** the use cases and routes in `packages/api/src/modules/users/`; changing one's own password; «Настройки» → «Сотрудники» in the web; the app's password change screen; and the carry-over of passwords and permission sets on a restore (#87). It needs no migration.

**And changes two things R0 built:**
- **`isSetUp`** (`packages/api/src/modules/setup/set-up.ts`) holds while any user has chosen a password (`must_change_password = 0`).
  - With temporary passwords for staff, that could one day be nobody: after the server command of decision 2 resets the only owner's password, or after a restore brings back passwords reset since (#87). The server would then wait for its setup again, and finishing it revokes every other device.
  - So it also holds for a server whose setup finished: one whose audit log has `setup.finished`, as every server set up since #93 has, or one with a user who has a recovery code, as every server set up before #93 gave its owner.
  - It reads backups too (`madeAfterSetup`), so a backup of such a server still restores.
- **The web's gate** shows the setup only while the server waits for it (see Web). Today it shows the setup to anyone with a password to change.

## Data

No new table or column.

- **`users`:**
  - `login`: as `normalizeLogin` keeps it. `UNIQUE (workshop_id, login)` covers every user, deactivated ones too.
  - `display_name`: one line, 1–120 characters; not unique.
  - `password_hash`: scrypt. No answer, log line, audit entry or `operations` row ever holds it.
  - `status`: `active` or `deactivated` (CHECK).
  - `must_change_password`: set by a create and a reset, and cleared when the user chooses their own.
  - `version`: raised by every change this module makes, the user's own password change included.
  - `recovery_code_hash`: only servers before #93 have one. This module never reads or writes it.
- **`permission_sets`:** the five preset rows the setup made for the workshop, and the sets it makes (decision 1). A set of its own has a `name`, and its codes in `permission_set_permissions`.
- **`user_permission_sets`:** one to ten sets per user.
- **`sessions`:** read for the card. Written (`ended_at`) by a deactivation, a reset, a password change and ending a session.
- **`pairing_codes`:** a deactivation expires the user's unused codes.

## Rules

### Logins and names

- **Login:** what `isValidLogin` accepts, as the setup does: letters of any script, digits and `.`, `_`, `-`, `@`, at most 64 characters, with no spaces. Anything else answers 400 `VALIDATION_FAILED`.
  - The server keeps it as `normalizeLogin` leaves it: NFKC, trimmed and lowercased. So «Ivan.Petrov» is kept as «ivan.petrov», and «ИВАН» and «иван» are one login.
  - Signing in takes any text, normalized the same way (R0).
- **Unique in the workshop,** among all its users, deactivated ones included: a login taken answers 409 `LOGIN_TAKEN`. The unique index is the backstop.
  - A deactivated user keeps their login, so the history and a reactivation stay unambiguous. Renaming the deactivated account frees it.
- **Display name:** one line (`singleLine`), 1–120 characters (`NAME_MAX_LENGTH`); a blank one answers 400 `VALIDATION_FAILED`. It needn't be unique: the lists show the login beside it.
- **Order:** users are listed by `nameKey(display_name)`, then `id`, sorted in memory. A workshop has tens of users at most, so there is no key column and no paging.

### Passwords

- **Length:** 8 to 1,024 characters (`PASSWORD_MIN_LENGTH`, `PASSWORD_MAX_LENGTH`), as at the setup; 400 `VALIDATION_FAILED` otherwise. R1 has no other rule.
- **Hashing:** scrypt (`hashPassword`), before the transaction, since nothing is awaited inside one.
- **Temporary passwords:** a create and a reset set `must_change_password`.
  - Until the user chooses their own, they reach only the routes `servedBeforePasswordChange`: the session, signing out and changing the password (and the setup's, which answer `ALREADY_SET_UP`).
  - Every other route answers 403 `PASSWORD_CHANGE_REQUIRED` (R0's guard), and the session says `passwordChangeRequired`.
- **Changing one's own password** (`POST /api/v1/auth/change-password`) takes the current password and the new one.
  - **A wrong current password** answers 403 `WRONG_PASSWORD`. Five in 15 minutes, per user and per device, answer 429 `RATE_LIMITED` with `Retry-After`, as a restore's confirmation does (architecture §15).
  - **A new password equal to the current one** answers 422 `SAME_PASSWORD`, so a temporary password can't stay.
  - **What it does:** it keeps the new hash, clears `must_change_password` and raises the user's `version`. The user's other sessions end, and the one that asked goes on, as when the owner finishes the setup. The answer is the session.
  - **A retry after a lost answer:** when the current password sent no longer matches, but the new one does, the answer is the session, and nothing changes. A request that matches neither counts as a wrong password.
  - **Before the setup:** while the server waits for it, the answer is 409 `SETUP_REQUIRED`. The owner a new server made chooses a password by finishing the setup, which also names the workshop and revokes the devices that signed in as admin meanwhile.

### Creating a user (AUTH-002)

- **What the owner gives:** the login, the display name, a temporary password, and one or more permission sets. The user is active, with `must_change_password` set.
- **No invitations:** the server has no email and no internet. The owner tells the person the login and the temporary password. At the first sign-in, in the browser or the app, MotoService asks for a password of their own.
- **Retries:** creating takes an `Idempotency-Key`, through `postOnce` (operation `create_user`).
  - **Without passwords:** the request `postOnce` compares leaves out the new user's password and `callerPassword` (decision 4). It hashes requests with SHA-256, which is fast, and `operations` must hold nothing a password could be guessed from. So a retry with the same key gets the user it made, even with another password typed.
  - **The login check** runs inside `postOnce`, after the lookup of the stored result. So a retry of a create that went through gets the user, not `LOGIN_TAKEN`. A 409 rolls back and is never stored.
  - **What is kept:** `operations` keeps only the new user's id, and a retry answers with the user as it is now.
  - **In the web:** the form keeps one key until the server confirms the save or the user changes what was typed, as the clients form does. The temporary password counts too: the answer never carries it, so the web shows the one it sent.

### Editing

- **What an edit changes:** the display name, the login and the permission sets sent, with the `version` it read. A mismatch answers 409 `CONFLICT`.
- **Deactivated users too:** renaming one frees a login. The owner may also change a deactivated user's sets, or reset their password, before reactivating them.
- **Permission sets:** one to ten ids, without repeats (400 `VALIDATION_FAILED` otherwise), of the workshop's sets. Any other id answers 422 `PERMISSION_SET_NOT_FOUND`.
- **An edit that changes nothing,** as the server would store each field, with the sets compared as a set, answers with the user as it is: no new `version` and no audit entry. Its `version` must still match.
- **When new sets apply:** `authenticate` reads the user's permissions at every request (`permissionsOf`), so new sets apply from the user's next request, and no session ends.
  - The web asks `GET /api/v1/auth/session` again after a 403 `FORBIDDEN`, and when its window regains focus.
  - The app asks it when it comes to the front, and after a 403 `FORBIDDEN`.
- **A new login** is the one to sign in with from then on. The user's sessions go on.

### Resetting a password (AUTH-006)

- **What the reset does:** the owner sets a new temporary password, with the user's `version`. In one transaction, the server:
  - keeps its hash and sets `must_change_password`;
  - raises the `version`;
  - ends all the user's sessions, so that their next request, on any device, answers 401 `UNAUTHENTICATED`.
- **Then** the user signs in with the temporary password and chooses their own.
- **Not one's own password:** 409 `OWN_ACCOUNT`. One's own is changed with the current one.
- **A retry after a lost answer:** when the user must change their password and the one sent already is it, the answer is the user as it is, whatever the `version`. The server checks it against the stored hash before the transaction.
- **A deactivated user's password** can be reset too. They still can't sign in until they are reactivated.
- **The only owner's lost password:** decision 2.

### Deactivating and reactivating (AUTH-003)

- **Deactivating,** with the `version`, is one transaction:
  - the status becomes `deactivated`, and the `version` goes up;
  - every session of the user ends (`ended_at`), so that a reactivation never brings one back. `authenticate` would refuse them anyway, at their next request;
  - the unused pairing codes the user asked for expire, as when a device is revoked.
- **Signing in** is then refused as a wrong password is: 401 `INVALID_CREDENTIALS`, after the same scrypt work (R0). So the sign-in never tells anyone that the account exists.
- **Nothing is deleted.** Every record that names the user keeps naming them, with their current display name: readings' authors, audit entries, and work orders' assignments, status history and comments.
- **What stays:**
  - their permission sets, which grant nothing meanwhile and come back with them;
  - the devices they used, which are the workshop's. A phone that leaves with the person is revoked in «Устройства».
- **Refused:** deactivating oneself (409 `OWN_ACCOUNT`), and the last owner (409 `LAST_OWNER`).
- **Reactivating,** with the `version`: the status becomes `active`. The old password works again; the old sessions don't.
- **Retries:** deactivating a deactivated user, or reactivating an active one, answers with the user as it is, whatever the `version`, as archiving a client does.

### The last owner

- The workshop always keeps at least one active user with the owner preset, which alone holds `users.manage`: sets the workshop makes never do (decision 1). So nobody can lock the workshop out of managing its staff.
- Taking the owner preset from its last active holder, or deactivating them, answers 409 `LAST_OWNER` and changes nothing. The check runs inside the transaction, on the state after the change.

### Confirming with one's own password (decision 4)

- **What needs it:** a change to who the active owners are, or to an owner's password. The caller's own password goes in `callerPassword` for:
  - creating a user with the owner preset;
  - giving the owner preset, or taking it;
  - deactivating or reactivating a user who holds it;
  - resetting such a user's password.
- **A missing one** answers 403 `WRONG_PASSWORD`, and so does a wrong one, which counts toward the limit of changing one's own password: five in 15 minutes, per user and per device. The web knows beforehand when the field is needed.
- **Why:** someone who walks up to an owner's unattended PC can't make themselves an owner, or lock the owner out. A mechanic's account needs no confirmation.

### The caller, checked again

- Each use case reads its caller again inside its transaction: a live session and an active user; and, but for changing one's own password, no password to change and `users.manage`.
- **Why:** a request's authentication and its transaction are apart, since the password's scrypt runs between them, and two owners may act on each other at once.
- A caller who lost any of these meanwhile gets 401 `UNAUTHENTICATED` or 403 `FORBIDDEN`, as the route guard would, and nothing changes. So of two owners who deactivate each other at once, one stays active.

### Sessions (AUTH-007)

- **The card** lists the user's live sessions: not ended, and within their absolute limit and the idle limit (architecture §10).
  - Each has its device's name and kind, when it began, when it was last used, and whether it is the caller's own.
- **The last sign-in** is when the user's newest session began. **The last use** is the newest `last_seen_at` of their sessions, to the minute or so. Both are null until the user first signs in.
- **Ending a session:**
  - It sets `ended_at`, and the session's next request answers 401 `UNAUTHENTICATED`.
  - Its device stays paired, and anyone may sign in on it again.
  - Ending a session that has ended already answers with the card as it is. Ending the caller's own session signs them out.
- **All of a user's sessions** end with a reset or a deactivation.

### Permission sets

- **A user's permissions** are every permission of every set they hold (`permissionsOf`, R0).
- **The presets:** Owner, Receptionist, Mechanic, Seller/storekeeper and Finance, one row each per workshop, made at the setup. Their names are in the string catalogs (see Web).
  - **Codes from the code:** their codes come from `presetPermissions`, so a release that adds codes to a preset extends every holder at once. The audit log records nothing then, since nobody in the workshop changed anything; the release notes say what changed.
  - **A new preset:** the release that adds one adds its row to every workshop.
  - **An older release:** a preset or a code that the running release doesn't know, as after going back to an older one, grants nothing (R0).

### Sets the workshop makes (decision 1)

- **A set** has a name and codes.
  - **The name:** one line, 1–60 characters, unique in the workshop by `nameKey`: 409 `PERMISSION_SET_NAME_TAKEN`. The unique index catches only an exact repeat.
  - **The codes:** one or more codes of the catalog, never `users.manage` (400 `VALIDATION_FAILED`). Managing staff stays with the owner preset, and the last-owner rule needs nothing more.
- **Given alongside presets:** a receptionist holds «Приёмщик / администратор», and a set «Показания задним числом» with `readings.lower` adds what [vehicles](vehicles.md) keeps for the owner.
- **Editing** a set's name and codes takes its `version`. Its holders get the new codes at their next request. An edit that changes nothing answers with the set as it is.
- **Deleting:**
  - Only a set nobody holds, deactivated users included: 409 `PERMISSION_SET_IN_USE` otherwise.
  - A set is configuration, not a document, so it is deleted. Its audit entry keeps its name and codes.
  - It takes the set's `version`. Deleting a set that is gone answers 404 `NOT_FOUND`, which the web takes as done.
- **Presets** are neither edited nor deleted: 422 `PRESET_READ_ONLY`.
- **Codes the running release doesn't know** grant nothing and aren't listed. An edit on that release drops them.
- **Names of codes:** the web names every code of the catalog in `packages/i18n`, grouped by area (see Web). A test fails on a code without a name, so each module's contracts PR names the codes it adds.
- **Creating** takes an `Idempotency-Key`, through `postOnce`; `operations` keeps the new set's id.

### Who can be assigned to work

- **No staff list for other modules:** this module adds none. A module that assigns people lists its candidates under its own permission.
- **The helper:** `activeUsersHolding(db, workshopId, code)` in `packages/api/src/modules/users/` gives the active users whose sets give them the code, in name order.
- **Work orders** use it for `GET /api/v1/work-orders/assignees`, under `work_orders.read`. An active user who holds `work_orders.read` can be assigned.
- **Dropping out:** a user deactivated, or whose sets lose the code, drops out of the list. The orders that name them keep doing so.
- **Names:** a record that names a user embeds their display name, deactivated or not, as readings name their author. So no client needs `users.manage` to show a name.
- **Recommended to work orders:** their answers say whether each assignee is still active. The card then marks a deactivated one «учётная запись отключена», and the receptionist gives their open orders to someone else.

### Restores and going back (#87)

- **What happens now:** a restore (architecture §15) and going back by hand (ADR 0002) put an earlier database in place. Their finish already ends every session, expires the pairing codes, and takes access away again from the devices revoked and the users deactivated since.
- **What this module adds:** the finish (`carryOverOf`, `carryOverOfGoingBack`) also carries over, for each user both databases know:
  - the password hash and `must_change_password` of the replaced database, the newer one. A password changed or reset since still works, and the old one doesn't;
  - the sets taken away since. A set the user no longer holds there is taken from them, a code removed from a set since is removed again, and a set deleted since is taken from its holders. Nothing is ever gained.
- **The audit log** records each change, as it records the devices the finish revokes.
- **Never without an owner:** carrying over could leave no active user with the owner preset, such as when the owner who took over was added after the backup. Then the users who hold the preset in the restored data keep it and stay active, and the server's log says so.
- **Going back:** no migration changes what it reads. An older version reads the newer database's `users` and sets as they are.

### Audit

- **Every change** writes an `audit_log` entry in its transaction, with the caller as the author, their device and the time. The entity is the user (`user` and its id), the session or the set.
- **No personal data, no secrets:**
  - A user's login and display name are recorded by name only, as `[null, null]`, as the clients spec does with a client's name.
  - No entry ever holds a password or a hash.

| Action | When | `changes` |
|---|---|---|
| `user.created` | a create | `login` and `displayName` as `[null, null]`; `status` `[null, "active"]`; `permissionSets` `[null, [ids]]` |
| `user.updated` | the name or the login changes | whichever changed, as `[null, null]` |
| `user.permission_sets_changed` | the sets change | `permissionSets`: the ids before and after, sorted |
| `user.password_reset` | a reset | `mustChangePassword` `[before, true]` |
| `user.password_changed` | the user changes their own, as at the setup (R0) | `mustChangePassword` `[true, false]`, when it was set |
| `user.deactivated`, `user.reactivated` | | `status`, before and after |
| `auth.session_ended` | the owner ends a session | none |
| `permission_set.created`, `.updated`, `.deleted` | decision 1 | `name` and `permissions`, with their values: they hold no personal data |

## Permissions

- **No new code.** `users.manage`, which lets a user add staff, deactivate them and give them permission sets, covers every route of this module but one.
- **Changing one's own password** is for any signed-in user (`signedIn: true`), including one who must change theirs (`servedBeforePasswordChange`).
- **Seeing the staff list** needs `users.manage` too: spec §12 keeps user management under its own permission. Each module shows the names it needs (Rules → Who can be assigned to work).

| Preset | Codes of this module |
|---|---|
| Owner | `users.manage`, as every code |
| Receptionist, Mechanic, Seller/storekeeper, Finance | none |

Sets the workshop makes never hold `users.manage` (decision 1).

## API

| Route | Requires | Does |
|---|---|---|
| `GET /api/v1/users` | `users.manage` | The staff: `{ users: [UserSummary] }`, in name order. `deactivated`: `false` by default; `true` lists the deactivated alone |
| `POST /api/v1/users` | `users.manage` | Creates a user: `{ login, displayName, password, permissionSetIds, callerPassword? }`. Requires an `Idempotency-Key`. Answers 201 with the card |
| `GET /api/v1/users/{userId}` | `users.manage` | The card |
| `PATCH /api/v1/users/{userId}` | `users.manage` | Changes the `displayName`, `login` and `permissionSetIds` sent, with `version` and `callerPassword?` |
| `POST /api/v1/users/{userId}/reset-password` | `users.manage` | `{ version, password, callerPassword? }`: a new temporary password; ends the user's sessions |
| `POST /api/v1/users/{userId}/deactivate` | `users.manage` | `{ version, callerPassword? }` |
| `POST /api/v1/users/{userId}/reactivate` | `users.manage` | `{ version, callerPassword? }` |
| `POST /api/v1/users/{userId}/sessions/{sessionId}/end` | `users.manage` | Ends one of the user's sessions, and answers the card |
| `GET /api/v1/permission-sets` | `users.manage` | The sets a user can be given: `{ sets: [PermissionSet] }`, the presets first, in the catalog's order, then the workshop's by name |
| `POST /api/v1/auth/change-password` | signed in, and served before a password change | `{ currentPassword, newPassword }`; answers the session |

With decision 1:

| Route | Requires | Does |
|---|---|---|
| `POST /api/v1/permission-sets` | `users.manage` | `{ name, permissions }`. Requires an `Idempotency-Key` |
| `PATCH /api/v1/permission-sets/{setId}` | `users.manage` | Changes the `name` and `permissions` sent, with `version` |
| `POST /api/v1/permission-sets/{setId}/delete` | `users.manage` | `{ version }`: deletes a set nobody holds. Answers 204 |

- **Shapes:**
  - **`UserSummary`:** `id`, `login`, `displayName`, `status` (`active` or `deactivated`, a plain string), `permissionSets` (`[{ id, preset, name }]`: `preset` is a preset's code and `name` a set's own name, one of them null), `mustChangePassword`, `lastSignInAt` (null until then) and `version`.
  - **The card, `User`:** the summary, with `lastSeenAt`, `sessions`, `createdAt` and `updatedAt`.
    - Each session: `id`, `device` (`{ id, kind, name }`), `signedInAt`, `lastSeenAt`, and `current`, whether it is the caller's.
  - **`PermissionSet`:** `id`, `preset`, `name`, `permissions` (the codes, a preset's from the code), `holders` (`[{ id, displayName, status }]`) and `version`.
  - Every change answers with the card, and the password change with the session, as sign-in does.
- **No paging:** a workshop has tens of users and sets at most. Each list is a named object, so it can gain a cursor later.
- **Ids in the path:** an unknown one, or one of another workshop, is 404 `NOT_FOUND`: a user, or a set. So is a session that isn't the user's.
- **Errors:**
  - New: `LOGIN_TAKEN`, `LAST_OWNER`, `OWN_ACCOUNT` and `SETUP_REQUIRED` (409); `PERMISSION_SET_NOT_FOUND` and `SAME_PASSWORD` (422).
  - New with decision 1: `PERMISSION_SET_NAME_TAKEN` and `PERMISSION_SET_IN_USE` (409); `PRESET_READ_ONLY` (422).
  - Reused: `WRONG_PASSWORD` (403), `RATE_LIMITED` (429), `CONFLICT`, `NOT_FOUND`, `VALIDATION_FAILED`, `IDEMPOTENCY_KEY_REUSED` and `PASSWORD_CHANGE_REQUIRED`.
- **Additive only:** sign-in, sign-out, the session and the setup keep their shapes, and the setup keeps answering `CONFLICT` for a login taken.
  - `Session.passwordChangeRequired` and the message of `PASSWORD_CHANGE_REQUIRED` describe staff with a temporary password too, and name `POST /auth/change-password`. oasdiff accepts a new description.
  - The routes of decision 1 join the contract only once the owner decides, since a route in `/api/v1` can never leave it.
- **No user enumeration:**
  - Sign-in answers an unknown login, a deactivated user and a wrong password alike (R0).
  - Changing a password concerns only the caller's own account.
  - Every other route needs `users.manage`, whose holders see the list anyway.
- **Logs:** no route puts a password in a URL, and the server never logs request bodies.

## Web

### «Сотрудники»

- **Where:** «Настройки» → «Сотрудники», with the hint «Сотрудники мастерской: учётные записи, права и пароли», for a user with `users.manage`. Without it, the page says «У вас нет права управлять сотрудниками.»
- **The list:**
  - the intro «Кто входит в MotoService и что каждому можно. Права складываются из всех наборов, выданных сотруднику.»;
  - the button «Новый сотрудник», and the switch «Отключённые»;
  - the link «Наборы прав» (decision 1).
  - Rows show the name, the login, the sets («Механик · Приёмщик / администратор»), «Временный пароль» while the user must change theirs, «Последний вход 02.01.2027, 10:15» or «Входов ещё не было», and «Это вы» on the caller's own row. At 360 px the rows become cards.
  - No deactivated user: «Отключённых сотрудников нет.»
  - A load that fails: «Не удалось загрузить список сотрудников.», with «Повторить».
- **One owner:** while a single active user holds the owner preset, the list says «Права владельца есть только у одной учётной записи. Если её пароль забудут, сбросить его будет некому: дайте права владельца ещё одному сотруднику.»

### The card

- **Who:** the name, then «Логин: ivan.petrov» and «Права: Механик».
- **State:**
  - a deactivated user: «Учётная запись отключена: войти с неё нельзя.»;
  - a temporary password: «Временный пароль: при входе MotoService попросит сменить его.»;
  - «Последний вход 02.01.2027, 10:15» or «Входов ещё не было», and «Последняя работа 02.01.2027, 11:40», as the devices list says it.
- **«Где выполнен вход»:** each session's «Компьютер» or «Телефон» and device name, «Вход 02.01.2027, 10:15» and «Последняя работа 02.01.2027, 11:40».
  - «Это устройство» on the caller's own, and «Завершить» on the others, named «Завершить сеанс на «Chrome · Windows»» for screen readers. Ending asks nothing first: whoever it signs out can sign in again.
  - None: «Сейчас вход не выполнен ни на одном устройстве.»
  - A network error: «Нет связи с сервером, и неизвестно, завершён ли сеанс. Проверьте сеть и попробуйте снова.» Any other failure: «Не удалось завершить сеанс. Попробуйте снова.»
- **Actions:** «Изменить», «Сбросить пароль», and «Отключить», or «Включить» for a deactivated user.
  - On the caller's own card, only «Изменить», with «Свой пароль меняют в меню: «Сменить пароль».»

### The forms

- **«Новый сотрудник»:**
  - «Имя», with the hint «Так сотрудника увидят в заказ-нарядах и журналах, например Иван Петров.»;
  - «Логин», with the hint «Буквы, цифры и знаки . _ - @, не длиннее 64 знаков. Заглавные и строчные буквы не различаются.»;
  - «Временный пароль», shown as typed, with the button «Придумать» and the hint «Не короче 8 знаков. При первом входе MotoService попросит сменить его.» «Придумать» fills in three groups of four letters and digits, such as 7KQ4-M2XD-9H3B, from the alphabet of pairing codes, which has no look-alike characters;
  - «Права»: a checkbox for each set, with its hint (see below);
  - «Сохранить» and «Отмена».
- **After a create,** the card opens with «Сотрудник добавлен. Передайте логин «ivan.petrov» и временный пароль 7KQ4-M2XD-9H3B: при первом входе MotoService попросит придумать свой.» The password shows only until the page is left; no answer of the server carries it.
- **«Изменить данные сотрудника»:** «Имя», «Логин» and «Права», with «Сохранить» and «Отмена».
  - A changed login adds the hint «Входить нужно будет с новым логином.»
  - Unticking one's own owner preset asks first: «Снять с себя права владельца? Вы сразу потеряете доступ к сотрудникам, настройкам и резервным копиям. Вернуть права сможет только другой владелец.», with «Снять права» and «Отмена».
- **«Ваш пароль» (decision 4):** a form or a dialog asks for the caller's own password when it changes who the active owners are, or an owner's password, with the hint «Изменение касается прав владельца, поэтому подтвердите его своим паролем.»
- **All forms** work at 360 px, in one column, with large checkboxes.

### The preset names

| Preset | Name | Hint |
|---|---|---|
| `owner` | «Владелец» | «Все права: сотрудники, настройки, финансы, отчёты и восстановление из резервной копии» |
| `receptionist` | «Приёмщик / администратор» | «Клиенты, техника, календарь, заказ-наряды, продажи, разрешённые оплаты» |
| `mechanic` | «Механик» | «Назначенные заказ-наряды: работы, материалы, комментарии, показания» |
| `seller` | «Продавец / кладовщик» | «Каталог, остатки, поступления, резервы, продажи» |
| `finance` | «Финансовый пользователь» | «Платежи, возвраты и финансовые отчёты» |

The hints describe each role as spec §2 does; its codes grow to match as the modules arrive. A preset the web doesn't know shows as «Набор прав».

### Dialogs

- **«Сбросить пароль?»:**
  - «Все входы сотрудника «Иван Петров» закончатся сразу. Войти можно будет только с новым временным паролем, а затем MotoService попросит придумать свой.»;
  - the field «Новый временный пароль», with «Придумать»;
  - «Сбросить пароль» and «Отмена».
  - After: «Пароль сброшен. Передайте сотруднику временный пароль 7KQ4-M2XD-9H3B.», until the page is left.
- **«Отключить сотрудника «Иван Петров»?»:**
  - «Все входы с этой учётной записи закончатся сразу, а войти снова будет нельзя. Заказ-наряды, показания и журналы, где она упоминается, сохранятся. Включить её снова можно в любой момент.»;
  - «Если на телефоне сотрудника осталось приложение MotoService, отключите и телефон: «Настройки» → «Устройства».»;
  - «Отключить» and «Отмена».
- **«Включить учётную запись «Иван Петров»?»:** «Входить можно будет с прежним паролем. Если его забыли, сбросьте пароль.», with «Включить» and «Отмена».

### One's own password

- **«Сменить пароль»,** above «Выйти» under the menu, opens «Смена пароля»:
  - «Текущий пароль», «Новый пароль» (hint «Не короче 8 знаков.») and «Новый пароль ещё раз»;
  - «Сменить пароль» and «Отмена».
  - After: «Пароль изменён. На других устройствах войдите с новым паролем.»
- **The gate (`apps/web/src/auth/auth-gate.tsx`):** a user signed in with a password to change gets:
  - the setup, as now, while the server waits for it (`GET /api/v1/setup`);
  - otherwise the screen «Смена пароля», with «Вы вошли с временным паролем. Придумайте свой, чтобы начать работу.», the three fields, «Сохранить и начать работу», and «Выйти».
- **Refreshing the session:** a 403 `FORBIDDEN` asks `GET /api/v1/auth/session` again (`main.tsx`), so the pages and buttons follow the sets the owner changed. So does saving one's own card, for the name under the menu.

### Errors

- **Under the fields:**
  - a login taken: «Этот логин уже занят. Выберите другой.»;
  - a login with other characters: «В логине могут быть только буквы, цифры и знаки . _ - @.»;
  - a short password: «Пароль должен быть не короче 8 знаков.»;
  - two passwords that differ: «Пароли не совпадают.»;
  - a wrong current password, or a wrong «Ваш пароль»: «Неверный пароль.»;
  - the same password again: «Новый пароль должен отличаться от текущего.»;
  - no set ticked: «Выберите хотя бы один набор прав.»
- **Too many wrong passwords:** the restore's words, «Слишком много неверных паролей. Попробуйте снова через {count} минут.», with the plurals «минуту», «минуты» and «минут», from `Retry-After`.
- **The last owner:**
  - taking the preset: «Это единственная учётная запись владельца: права владельца снять нельзя. Сначала дайте их другому сотруднику.»;
  - deactivating: «Это единственная учётная запись владельца: отключить её нельзя. Сначала дайте права владельца другому сотруднику.»
- **One's own account,** which the web never offers: «Это ваша учётная запись: отключить её или сбросить её пароль может только другой владелец.»
- **A set gone meanwhile:** «Одного из наборов прав уже нет. Загрузите страницу заново и выберите наборы ещё раз.»
- **A conflict:** «Карточку сотрудника уже изменили. Загрузите её заново и повторите правку.», with the button «Загрузить заново».
- **A network error** keeps what was typed, and says it can't tell whether the change was saved (spec §15 case 11). Sent again unchanged, the input is a retry, so nothing happens twice:
  - in the forms, the clients' words: «Нет связи с сервером: неизвестно, сохранилось ли. Нажмите «Сохранить» ещё раз, ничего не меняя, — копии не будет.»;
  - resetting: «Нет связи с сервером: неизвестно, сброшен ли пароль. Нажмите «Сбросить пароль» ещё раз, ничего не меняя.»;
  - deactivating or reactivating: «Нет связи с сервером: неизвестно, сохранилось ли. Нажмите кнопку ещё раз.»;
  - changing one's own: «Нет связи с сервером: неизвестно, сменился ли пароль. Нажмите «Сменить пароль» ещё раз, ничего не меняя.»
- **Anything else:** «Не удалось сохранить. Попробуйте снова.»

### «Наборы прав» (decision 1)

- **The page:**
  - the intro «Права складываются из всех наборов, выданных сотруднику. Готовые наборы обновляются вместе с MotoService, свои вы составляете сами.»;
  - «Готовые наборы»: each preset with its hint, and «Что входит», the names of its codes;
  - «Свои наборы»: each with its name, «5 прав», and «Есть у: Иван Петров, Анна Смирнова» or «Ни у кого нет»;
  - the button «Новый набор».
- **The form:** «Название», with the hint «Например: Старший механик»; «Права», with a checkbox for each code, grouped by area; «Сохранить» and «Отмена»; «Удалить набор» for a set nobody holds, which asks «Удалить набор «Старший механик»?».
- **Errors:**
  - «Набор с таким названием уже есть.»;
  - «Этот набор есть у сотрудников: сначала уберите его у них.»;
  - «Отметьте хотя бы одно право.»;
  - a conflict: «Набор уже изменили. Загрузите его заново и повторите правку.»;
  - a network error, with the clients' words.
- **Names of today's codes.** Work orders and later modules name theirs with their contracts:

| Area | Code | Name |
|---|---|---|
| «Клиенты» | `clients.read`, `.create`, `.edit`, `.archive` | «Просмотр клиентов», «Добавление клиентов», «Изменение клиентов», «Архив клиентов» |
| «Техника» | `vehicles.read`, `.create`, `.edit`, `.archive` | «Просмотр техники», «Добавление техники», «Изменение техники, в том числе смена клиента», «Архив техники» |
| «Техника» | `readings.create`, `readings.lower` | «Внесение показаний пробега и моточасов», «Показания не по порядку и смена единиц пробега» |
| «Прайс-лист» | `services.read`, `.create`, `.edit`, `.archive` | «Просмотр прайс-листа», «Добавление услуг», «Изменение услуг и цен», «Архив услуг» |
| «Мастерская» | `scan.resolve` | «Поиск по отсканированному коду» |
| «Мастерская» | `devices.manage` | «Подключение и отключение устройств» |
| «Мастерская» | `backups.manage`, `backups.restore` | «Резервные копии: просмотр, создание и скачивание», «Восстановление из резервной копии» |
| «Мастерская» | `users.manage` | «Управление сотрудниками»: listed in the owner preset, never offered for a set |

## App

- **A temporary password:** after a sign-in whose session says `passwordChangeRequired`, the app shows «Смена пароля» instead of Home. So does a check of the session that says so, or any answer `PASSWORD_CHANGE_REQUIRED`.
  - «Вы вошли с временным паролем. Придумайте свой, чтобы начать работу.»;
  - «Текущий пароль», «Новый пароль» and «Новый пароль ещё раз», with large touch targets;
  - «Сохранить пароль», and «Выйти».
  - Errors: «Пароль должен быть не короче 8 знаков.», «Пароли не совпадают.», «Неверный пароль.», «Новый пароль должен отличаться от текущего.», and «Слишком много неверных паролей. Попробуйте снова через %1$d минут.» as a plural.
  - A network error: «Нет связи с сервером: неизвестно, сменился ли пароль. Нажмите «Сохранить пароль» ещё раз, ничего не меняя.»
  - Success shows Home only once the server confirms.
- **A deactivated user, or a reset:** the app's next request, or its check of the session at start and whenever it comes to the front, answers `UNAUTHENTICATED`.
  - The app forgets the session token and wipes the local cache, as it already does (architecture §13), and says «Сеанс закончился. Войдите снова.»
  - It can't tell a deactivation from a session that ran out, since the server never says. Signing in then gets «Неверный логин или пароль.», or, after a reset, the temporary password works.
  - The phone stays paired, so the next person signs in on it.
- **A shared phone:** Home says «Вы вошли как Иван Петров.» The next person presses «Выйти», which wipes the cache, and signs in (R0). PIN, fingerprint and switching users: decision 3.
- **Permissions:** a 403 `FORBIDDEN` makes the app read the session again, so what it offers follows the sets the owner changed.
- **An older app** doesn't know `passwordChangeRequired`: for a user with a temporary password, every request but the session's answers 403 `PASSWORD_CHANGE_REQUIRED`, which it shows as an error. That user changes the password in a browser first, or the phone updates its app from the server. Everyone else's app works as before.
- **Not in R1:** changing one's own password in the app when nothing requires it, and everything else of this module, which stays in the browser.

## Acceptance criteria

1. **Create:** Given the owner, when they create «Иван Петров» with the login «Ivan.Petrov», a temporary password and the mechanic preset, then the list shows the user with the login «ivan.petrov» and «Механик». `audit_log` has `user.created` with the owner as its author, and none of the login, the name, the password or its hash.
2. **A temporary password:**
   - Given that user, when they sign in with the temporary password, then the session says `passwordChangeRequired`, and every route but the session, signing out and changing the password answers 403 `PASSWORD_CHANGE_REQUIRED`.
   - The web shows «Смена пароля», not the setup, and `POST /api/v1/setup/finish` answers `ALREADY_SET_UP`.
   - When they change it, then the routes the mechanic preset allows answer, and `GET /api/v1/setup` still says `needed: false`.
   - The app shows «Смена пароля» after the sign-in, and Home once the server confirms the change.
3. **Logins:** Given «ivan.petrov», a create with «IVAN.PETROV» answers 409 `LOGIN_TAKEN`, also once that user is deactivated. A login with a space answers 400 `VALIDATION_FAILED`. Once the deactivated account is renamed, the login can be used again.
4. **Passwords:**
   - A temporary password of 7 characters answers 400 `VALIDATION_FAILED`.
   - Changing a password to the same one answers 422 `SAME_PASSWORD`.
   - A wrong current password answers 403 `WRONG_PASSWORD`, and the sixth wrong one in 15 minutes 429 `RATE_LIMITED` with `Retry-After`.
5. **A retried create:** Given a create that timed out on the client's side, when it is sent again with the same `Idempotency-Key`, even with another password, then one user exists, and the second answer is that user. `operations` holds its id, and nothing computed from the password.
6. **Deactivation ends sessions:** Given a mechanic signed in on a phone and a PC, with a reading they entered, when the owner deactivates them, then:
   - the next request of each device answers 401 `UNAUTHENTICATED`, and their sessions have `ended_at`;
   - signing in answers 401 `INVALID_CREDENTIALS`, as a wrong password does;
   - their unused pairing codes no longer pair;
   - the reading still names them, and they aren't among the assignable users;
   - the app wipes its cache and says «Сеанс закончился. Войдите снова.»
7. **Reactivation:** Given that mechanic reactivated, then their old password signs them in, and their old session tokens still answer 401 `UNAUTHENTICATED`.
8. **The last owner:**
   - Given one active owner, when they untick their own owner preset, then the answer is 409 `LAST_OWNER`, and nothing changes.
   - Given two owners, either may deactivate the other, and neither may deactivate themselves: 409 `OWN_ACCOUNT`.
   - Given two owners who deactivate each other at once, one of them stays active.
9. **Reset:**
   - Given a mechanic signed in on a phone, when the owner resets their password, then the phone's next request answers 401 `UNAUTHENTICATED`.
   - The new temporary password signs them in and requires a change, and the old password fails. `audit_log` has `user.password_reset`, with no password.
   - The same reset sent again with the old `version` answers with the user, not a conflict.
   - The owner's own reset answers 409 `OWN_ACCOUNT`.
10. **The setup stays done:** Given owners A and B who reset each other's passwords at once, then at least one of them keeps their own password, and `GET /api/v1/setup` says `needed: false`. Given only the audit log's `setup.finished`, with every user's password temporary, it still says `needed: false`.
11. **Permissions change at once:** Given a receptionist signed in, when the owner replaces «Приёмщик / администратор» with «Механик», then:
    - their next `GET /api/v1/clients` answers 403 `FORBIDDEN`, and no session ends;
    - `user.permission_sets_changed` records the sets before and after;
    - after that refusal, the web's clients list says «У вас нет права просматривать клиентов.», with no new sign-in.
12. **One's own password:** Given a user signed in on a PC and a phone, when they change their password on the PC, then the phone's next request answers 401 `UNAUTHENTICATED`, and the PC stays signed in. Sent again after a lost answer, the change answers the session.
13. **Before the setup:** Given a new server, the owner `admin` changing the password through `POST /api/v1/auth/change-password` gets 409 `SETUP_REQUIRED`, and the setup stays needed.
14. **Sessions on the card:** Given a mechanic signed in on two devices, then their card lists both, with their device names. When the owner ends one, its next request answers 401 `UNAUTHENTICATED`, and the other still works. A session that has ended or run out isn't listed.
15. **Confirmation (decision 4):**
    - Given an owner, when they give another user the owner preset without `callerPassword`, or with a wrong one, then the answer is 403 `WRONG_PASSWORD`, and nothing changes. With theirs, it is saved.
    - Creating a mechanic needs no confirmation.
16. **Conflict and no change:** Given two owners who opened the same user at version 3, when the first saves and then the second saves, then the second gets 409 `CONFLICT`. An edit that sends the login in capitals and the same sets answers with the user as it was, with the same `version` and no audit entry.
17. **Assignable users:** Given an active mechanic, a deactivated mechanic and an active seller, then `activeUsersHolding(…, 'work_orders.read')` lists only the active mechanic. Once the owner takes that mechanic's preset away, it lists nobody.
18. **A restore (#87):** Given a backup made before a user's password was changed and before a set was taken from them, when it is restored, then the new password works and the old one doesn't, and the set stays taken. Given a backup whose only owner was deactivated since, by an owner added after it, that owner stays active after the restore. Going back by hand behaves the same.
19. **The audit log:** no entry of this module holds a password, a hash, a login or a display name.
20. **Permission matrix:** every route of this module, for every preset, an unpaired device and a signed-out one. Only the owner preset reaches the users and sets routes. Every signed-in user, one with a temporary password included, reaches `POST /api/v1/auth/change-password`.
21. **Another workshop:** Given a user and a set of another workshop in the database, then every route naming the user in its path answers 404 `NOT_FOUND`, and neither is ever listed. An edit naming the set answers 422 `PERMISSION_SET_NOT_FOUND`.
22. **Network error:** Given the server is unreachable when a form or a dialog of this module is saved, then it keeps its input, never says it saved, and says it can't tell whether it was (spec §15 case 11). Sending it again unchanged does it once.
23. **Sets the workshop makes (decision 1):**
    - Given a set «Показания задним числом» with `readings.lower`, when the owner gives it to a receptionist, then their next out-of-order reading is accepted with a reason.
    - When the owner takes `readings.lower` out of the set, then the receptionist's next such reading answers 403 `FORBIDDEN`.
    - A set with `users.manage` answers 400 `VALIDATION_FAILED`. Deleting a set someone holds answers 409 `PERMISSION_SET_IN_USE`, and editing a preset 422 `PRESET_READ_ONLY`.
    - A test fails on a catalog code without a Russian name.

## Later

- Changing one's own password in the app when nothing requires it.
- A user's change log on their card, under `audit.read`, once work orders bring it.
- The open work orders a user is assigned to, on their card.
- A temporary password that expires unused.
- Signing oneself out everywhere else, and ending all of a user's sessions without a reset.
- Refusing common or leaked passwords.

## Decisions for the owner

Each changes data or a flow. The rules above follow the recommended default until the owner decides.

1. **Permission sets the workshop makes.**
   - **Options:**
     - (a) in R1, as this module's last issues, after the ones work orders need: named sets of chosen codes, given alongside the presets, never with `users.manage`;
     - (b) after R1;
     - (c) never: presets only.
   - **Recommended:** (a). [Vehicles](vehicles.md) keeps `readings.lower` for the owner, and tells a workshop that finds this too strict to give the receptionist a set with it. [Services](services.md) leaves price changes to the owner, and [work orders](work-orders.md) keep `work_orders.prices` and `work_orders.read_all` from mechanics, whom a senior mechanic may outgrow. Without sets of its own, a workshop can grant any of these only through the owner preset, which gives everything, staff and restores included.
   - **What it costs:** the tables exist, so no migration; a Russian name for every code, which each later module adds with its codes; and one page.
2. **The lost password of the only owner.**
   - **Options:**
     - (a) a command on the server, run with sudo, that gives a login a new temporary password and ends its sessions, with no author in the audit log;
     - (b) nothing more: the staff page urges a second owner, and otherwise someone edits the database by hand.
   - **Recommended:** (a), as its own issue in R1 (server and packaging). With no email, it is the only way back for a workshop with one owner, and architecture §10 already names it. Whoever has root on the server box can read and change the database anyway (architecture §10, threat model), so the command gives nobody a new power.
3. **PIN, fingerprint and switching users on a shared phone.** Agent-workflow §7 lists them in the app shell.
   - **Options:** (a) a feature spec of their own for the app shell, later in R1; (b) in this module.
   - **Recommended:** (a). A shared phone works today: sign out, sign in, and the cache goes with the session. A PIN needs its own design: where it is kept and checked, how many tries it gets, what it unlocks, and when the app locks. And it blocks nothing in work orders.
4. **Confirming changes to owners with one's own password.**
   - **Options:** (a) no confirmation: the audit log records who did it; (b) the caller's password for a change to who the active owners are, or to an owner's password, as for a restore.
   - **Recommended:** (b). Otherwise someone at an owner's unattended PC can give themselves the owner preset, then deactivate the owner. It costs a field in the rare forms that touch owners.

## Issues

1. **Contracts: users.** The zod schemas, the route stubs with their permission codes, answering 501, and the new error codes. The new descriptions of `passwordChangeRequired` and `PASSWORD_CHANGE_REQUIRED`. The regenerated `openapi.json` and TypeScript and Kotlin clients, and test factories for users. No migration. Without decision 1's routes.
2. **Server: users** (after 1):
   - the use cases and routes, with the caller checked again, the last-owner rule, the confirmation and the password limit;
   - `activeUsersHolding` and `isSetUp`;
   - the carry-over of #87, which it closes;
   - tests, with the permission matrix;
   - architecture §7.5, §10 and §17, and "This edition" notes in [spec/modules/auth.md](../spec/modules/auth.md) on AUTH-002 (no invitations) and AUTH-006 (a reset by the owner), as AUTH-005 and AUTH-007 have.
3. **Web: «Сотрудники»** (after 2): the list, the card, the forms and dialogs, «Сменить пароль», the gate's password screen, a fresh session after `FORBIDDEN`, the preset names, and E2E tests at 1366 and 360 px.
4. **App: a temporary password** (after 2): the password screen, reading the session again after `FORBIDDEN` and `PASSWORD_CHANGE_REQUIRED`, the strings, and unit and instrumented tests.
5. **Sets the workshop makes** (decision 1, after 2): their contracts and server, then the web, with the names of every code in `packages/i18n` and the test that every code has one.
6. **The server command for a lost password** (decision 2, after 2): the command in the bundle, a wrapper that `install.sh` installs, and a test in CI's package job.

Work orders' contracts can follow issue 1. Their assignees route needs issue 2's `activeUsersHolding`.
