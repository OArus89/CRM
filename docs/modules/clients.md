# Clients

The feature spec for spec §9.2 ([spec/modules/clients.md](../spec/modules/clients.md)) in release R1. Agent-workflow §3 says what a feature spec covers; the owner may revise any choice here, and the PR that changes one updates this file.

## Scope

| ID | Requirement | Priority | In R1 |
|---|---|---|---|
| CLI-001 | Create, view, edit and archive | P0 | Yes |
| CLI-002 | Search by name and phone | P0 | Yes |
| CLI-003 | The client's list of vehicles | P0 | Yes, with [vehicles](vehicles.md) |
| CLI-004 | History of work orders, sales and storage | P0 | Work orders, once they land in R1. Sales (R2) and storage (R3) add their own sections to the card |
| CLI-005 | A warning about a possible duplicate | P1 | Yes |
| CLI-006 | Several contact persons for an organization | P2 | Later. Until then, a free-text field holds other contacts |

## Data

A new table, `clients`. R1 has no way to delete a client; archiving hides one. Erasing a client's personal data on request is open: spec §12 leaves retention and deletion to a legal review before launch. If it is decided, erasing would blank the personal fields and keep the row, so that documents keep their client.

| Column | Type | Notes |
|---|---|---|
| `id` | TEXT | `newId()` |
| `workshop_id` | TEXT | FK to `workshops`. `UNIQUE (workshop_id, id)`, for the composite foreign keys of the tables that name a client |
| `type` | TEXT, not null | `individual` or `organization` (CHECK) |
| `name` | TEXT, not null | a person's full name or an organization's name, trimmed, 1–200 characters |
| `name_key` | TEXT, not null | `name` for search, duplicates and order: lowercased, ё as е, spaces collapsed. The server computes it, since SQLite's `lower()` and `LIKE` fold only ASCII |
| `phone` | TEXT | the main phone, as typed |
| `phone_key` | TEXT | the phone's digits, for search and duplicates; null when it has none. See Rules |
| `contacts` | TEXT | other phones, messengers or a contact person, as free text (CLI-006 is later) |
| `email` | TEXT | checked loosely: text, one @, text |
| `address` | TEXT | |
| `notes` | TEXT | |
| `archived_at` | INTEGER | when it was archived; null while active |
| `version` | INTEGER | optimistic concurrency |
| `created_at`, `updated_at` | INTEGER | server time, epoch milliseconds |

- **Indexes:** `(workshop_id, name_key, id)` and `(workshop_id, phone_key)`.
- **Length limits:** 2,000 characters for `contacts`, `address` and `notes`; 100 for `phone` and `email`.

## Rules

- **Required:** only the name. A walk-in may give no phone or email (spec §9.2: additional fields are not mandatory unless needed).
- **The phone's key:**
  - `phone_key` keeps the phone's digits.
  - Russian numbers share one form, 11 digits starting with 7. Eleven digits starting with 8 get a 7 in place of the 8, and ten digits get a 7 in front. So 8 (926) 123-45-67, +7 926 123 45 67 and 926 123-45-67 are the same.
  - Other numbers keep their digits as they are.
- **Search (CLI-002):** one query string finds a client in either of two ways.
  - **By name:** every word of the query, normalized like `name_key`, is found in `name_key`. So «иванов пётр» finds Пётр Иванов, whatever the words' order.
  - **By phone:** the query has at least 3 digits, and `phone_key` contains them. When they start with 8, a 7 in place of the 8 matches too. So «926123» and «8 926 123» both find +7 926 123-45-67.
  - **By phone, with letters:** each word of the query with a letter in it must be found in `name_key` as well. So «смирнова 903» finds Анна Смирнова, +7 903 111-22-33, but not Вера Козлова, +7 903 444-55-66. A query of digits alone has no such word.
  - The list is in name order, and paged (see API).
- **Possible duplicates (CLI-005):**
  - **What counts:** another client, active or archived, with the same `phone_key` or the same `name_key`. An archived one is the likeliest: a client who has come back.
  - **Not an error:** a family may share a phone.
  - **The check route:** the form asks it before saving and shows what it finds. The user opens a match, restores an archived one from its card, or saves anyway. An edit sends it only the name or the phone it changed.
  - **The check route for an edit:** when `exceptClientId` names a client of the caller's workshop, the route ignores a name or a phone whose key is already that client's, as the save does (see Edits). So a phone the client shares, accepted before and sent again written another way, finds no match. Any other `exceptClientId` only leaves that id out.
  - **The backstop:** a save still checks, inside its transaction. Without `confirmDuplicate: true`, a match there answers 409 `POSSIBLE_DUPLICATE`, with no list, and saves nothing. This covers a match made meanwhile, or a client that skipped the check; the form then asks the check route again.
  - **Edits:** only the fields an edit changes are checked, so fixing a name doesn't raise again a shared phone the user accepted before. The checks compare keys: a name changed only in case or spacing, or a phone written another way, is no change to them.
- **Archiving (CLI-001, spec §15 case 6):**
  - An archived client drops out of the default list, search and pickers, so no new document can name it.
  - Its card, vehicles and history stay as they are, and restoring brings it back.
  - Its vehicles aren't archived with it.
  - An archived client can't be edited: 422 `CLIENT_ARCHIVED`. It must be restored first.
  - Archiving a client that is already archived, or restoring one that is active, answers with the client as it is, whatever its version. So a retry after a lost answer never looks like someone else's change.
- **Concurrency:** an edit, an archive and a restore each carry the `version` the client read. A mismatch answers 409 `CONFLICT` and overwrites nothing.
- **An edit that changes nothing:** when each field it sends, as the server would store it, is as stored already, the edit answers with the client as it is: no new `version`, no new `updated_at` and no audit entry. Its `version` must still match.
- **Retries:**
  - Creating takes an `Idempotency-Key`, through `postOnce` (`packages/db`). The duplicate check runs inside it, after the lookup of the stored result. A 409 rolls back and is never stored, so a retry of a create that went through gets the client, not a warning about itself.
  - The request `postOnce` compares leaves out `confirmDuplicate`. A create whose answer was lost may be sent again confirmed: the check route finds the client it made, as a duplicate of itself, and the user saves anyway with the same key. That retry gets the client it made, not 422 `IDEMPOTENCY_KEY_REUSED`.
  - `operations` keeps only the new client's id, not the client: a retry answers with the client as it is now. No copy of personal data outlives an edit in `operations`.
  - The web form keeps one key until the server confirms the save or the user changes what was typed.
- **Audit:**
  - Creating, editing, archiving and restoring each write an `audit_log` entry in the same transaction, with the author and the time.
  - `type` and the archive state are recorded with their values. The personal fields (`name`, `phone`, `contacts`, `email`, `address` and `notes`) are recorded by name only, as `[null, null]`: the audit log holds no copy of personal data (CLAUDE.md, Audit).
- **The server's request log:** search terms are personal data, so the log records each request's path without its query string.

## Permissions

New catalog codes in `packages/domain/src/permissions.ts`:

| Code | Lets the user |
|---|---|
| `clients.read` | see the client list and cards, and possible duplicates |
| `clients.create` | create a client |
| `clients.edit` | edit a client |
| `clients.archive` | archive and restore a client |

| Preset | Codes |
|---|---|
| Owner | all |
| Receptionist | all four |
| Mechanic | none. A work order carries what the app shows about its client, under the work order's permission |
| Seller/storekeeper | `clients.read`, `clients.create`: a sale (R2) may need a new client |
| Finance | `clients.read`, for who owes what |

## API

| Route | Requires | Does |
|---|---|---|
| `GET /api/v1/clients` | `clients.read` | The list. Query parameters: `query`, `archived` (`false` by default; `true` lists the archive alone), `limit` (50 by default, at most 200) and `cursor`. Each row has the client's number of active vehicles |
| `POST /api/v1/clients/duplicates` | `clients.read` | The possible duplicates of a `name`, a `phone` or both, each optional, with an optional `exceptClientId` for an edit: `{ matches: [{ id, name, phone, archived }] }` |
| `POST /api/v1/clients` | `clients.create` | Creates a client. Requires an `Idempotency-Key`; 409 `POSSIBLE_DUPLICATE` unless `confirmDuplicate` |
| `GET /api/v1/clients/{clientId}` | `clients.read` | The client. Its vehicles come from `GET /api/v1/vehicles?clientId=…`, for a caller who also holds `vehicles.read` |
| `PATCH /api/v1/clients/{clientId}` | `clients.edit` | Changes the fields sent, with `version`, and `confirmDuplicate` as on create |
| `POST /api/v1/clients/{clientId}/archive` | `clients.archive` | Archives, with `version` |
| `POST /api/v1/clients/{clientId}/restore` | `clients.archive` | Restores, with `version` |

- **Paging:** this is the first paged list, and its shape sets the pattern.
  - A page is `{ items, nextCursor }`, where `nextCursor` is null on the last page.
  - The cursor is opaque. It holds the last row's sort key and id, and the query and filter it was made for.
  - A cursor sent with another query or filter answers 400 `BAD_REQUEST`, and the client starts again from the first page.
- **`Idempotency-Key`:** this is the first route that takes one, and it sets the pattern.
  - The header is required: 1–100 characters of letters, digits, `-` and `_`, such as a UUID. Missing or malformed, it answers 400 `VALIDATION_FAILED`, as any request that doesn't match the route's schema does.
  - The same key with another request, or from another device, answers 422 `IDEMPOTENCY_KEY_REUSED`, a new error code for `IdempotencyKeyReusedError`.
- **Errors:** an unknown id, or a client of another workshop, is 404 `NOT_FOUND`.

## Web

- **«Клиенты», the list:**
  - the search field «Поиск по имени или телефону»;
  - the switch «Архив»;
  - the button «Новый клиент».
  - Rows show the name, the phone, «Организация» for an organization, and the number of vehicles. At 360 px the rows become cards.
  - While the list asks the server for its rows, for another search, after a change or on coming back to the window, the rows shown stay, dimmed, and they, or the text that there are none, are marked busy for screen readers.
  - If reading them again fails, they stay, no longer dimmed, under «Не удалось загрузить список клиентов заново. Возможно, он устарел.» with «Повторить», which says «Загрузка…» while it reads them again; a screen reader hears each failure anew. Below the rows, the same words and «Повторить» take the place of «Показать ещё» until the rows are read again. A retry that goes through takes the focus from the notice, which goes, to the list.
  - «Показать ещё» and «Повторить» wait, while the rows are read, without being disabled, so that a keyboard on them keeps its place.
- **The client card:**
  - the name, the type, the phone as a `tel:` link, and the email;
  - the sections «Другие контакты», «Адрес» and «Заметки»;
  - the section «Техника», with the button «Добавить технику»;
  - «Заказ-наряды», once they exist;
  - the actions «Изменить» and «В архив», or «Вернуть из архива».
  - An archived client's card says «Клиент в архиве» and offers only «Вернуть из архива».
- **The form, for creating and editing:**
  - «Тип»: «Частное лицо» or «Организация»;
  - «ФИО», or «Название» for an organization;
  - «Телефон», «Другие контакты», «Эл. почта», «Адрес» and «Заметки»;
  - «Сохранить» and «Отмена».
  - It works at 360 px, in one column.
  - Saving with errors moves the focus to the first field that has one.
- **The duplicate dialog:**
  - «Похоже, такой клиент уже есть», listing the matches with their phones, and «в архиве» beside an archived one;
  - «Открыть» on each match;
  - «Всё равно сохранить».
  - A user without `clients.read` can't ask the check route. The backstop's 409 then shows the dialog without the list.
- **Archiving asks first:** «Перенести клиента в архив? Он пропадёт из поиска, а история сохранится.»
- **Errors:**
  - A network error, or a save that has no answer within 30 s (architecture §12), keeps what was typed, and says it can't tell whether the change was saved: «Нет связи с сервером: неизвестно, сохранилось ли. Нажмите «Сохранить» ещё раз, ничего не меняя, — копии не будет.» Sent again unchanged, the input is a retry (Rules → Retries), so nothing is saved twice (spec §15 case 11).
  - A conflict: «Карточку клиента уже изменили. Загрузите её заново и повторите правку.», with the button «Загрузить заново».
  - A save that changes nothing still asks the server, sending the `version` alone (Rules → An edit that changes nothing). If the client changed meanwhile, even by the user's own save whose answer was lost, it gets the conflict; if the client was archived meanwhile, «Клиента перенесли в архив. Верните его из архива, чтобы изменить.» The form says saved only once the server confirms (spec §15 case 11).

## App

In R1 the app shows clients read-only, in two places, with a button to call:
- **Work orders:** a work order carries its client's name and phone.
- **The vehicle card a scan opens:** the vehicle carries its client's name, and the card reads `GET /api/v1/clients/{clientId}` for the phone. Both need `clients.read`, which the app checks before it asks.

The phone shows as typed. The button dials the number it starts with, such as +7 495 123-45-67 of «+7 495 123-45-67 доб. 12», and shows only when there is one. Creating and editing clients stays in the browser in R1.

## Acceptance criteria

1. **Create:** Given a user with `clients.create`, when they create a client with only a name, then it is in the list and on its card, and `audit_log` has an entry with them as the author and no personal data.
2. **Search by name:** Given Пётр Иванов, when someone searches «иванов», «петр» or «Иванов Пётр», then he is found.
3. **Search by phone:**
   - Given a client with the phone +7 926 123-45-67, when someone searches «926123» or «8 926 123», then the client is found.
   - Given one saved as «926 123-45-67», then searching «+7 926 123» finds it too.
4. **Duplicate by phone:**
   - Given an active client with the phone +7 926 123-45-67, when the duplicate check gets the phone 8 (926) 123-45-67, then it returns that client.
   - When the create is sent without confirming, then the server answers 409 `POSSIBLE_DUPLICATE` and saves nothing.
   - When it is sent again with `confirmDuplicate: true`, then it is saved.
5. **Duplicate by name and in the archive:** Given an archived client «Пётр Иванов», when the duplicate check gets «пётр  иванов», then it returns that client, marked archived.
6. **An edit checks what it changes:** Given two clients who share a phone, accepted as such, when one's name is edited to a name no other client has, then the save needs no confirmation.
7. **No phone, no match:** Given two clients without a phone, when either is saved, then neither counts as the other's duplicate.
8. **Conflict:** Given two users who opened the same client at version 3, when the first saves and then the second saves, then the second gets 409 `CONFLICT`, and the first's change stays.
9. **Archive:**
   - Given an archived client, then the default list and search leave it out, and the archive shows it.
   - Its card still shows its vehicles, editing it answers 422 `CLIENT_ARCHIVED`, and restoring it brings it back.
   - Once work orders exist, its work orders stay intact (spec §15 case 6).
10. **A retried archive:** Given a client archived by a request whose answer was lost, when the same request is sent again with the old version, then it answers with the archived client, not a conflict.
11. **A retried create:** Given a create that timed out on the client's side, when it is sent again with the same `Idempotency-Key`, then one client exists, and the second answer is that client. `operations` holds its id and none of its fields.
12. **Paging:** Given 120 clients, when the list is read 50 at a time, then three pages hold each client once, in name order, and the third has no `nextCursor`. A cursor sent with another query gets 400 `BAD_REQUEST`.
13. **Permissions:** Given a user without `clients.read`, when they call `GET /api/v1/clients` or the duplicate check, then they get 403 `FORBIDDEN`. The permission matrix covers every route.
14. **Network error:** Given the server is unreachable when the form is saved, then the form keeps its input, never says it saved, and says it can't tell whether the change was saved (spec §15 case 11).
15. **Another workshop:** Given a client of another workshop in the database, when a route names it in its path, then the answer is 404 `NOT_FOUND`, and it is never in a list or among duplicates (spec §15 case 2). A vehicle naming it in a body gets 422 `CLIENT_NOT_FOUND` ([vehicles](vehicles.md)).
16. **The request log:** Given a search for a phone number, then the server's log records the request's path without the number.
17. **A save without changes:** Given a client changed or archived since the edit form read it, even by the user's own save whose answer was lost, when the form is saved with nothing changed, then it sends the `version` alone, and shows the conflict or that the client is archived, never the card as saved (spec §15 case 11).

## Later

- Contact persons for an organization (CLI-006).
- Erasing a client's personal data on request, once retention is decided (spec §12).
- Merging two clients found to be the same.
- The sales (R2) and storage (R3) sections of the card.
