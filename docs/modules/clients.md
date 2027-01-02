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
| CLI-006 | Several contact persons for an organization | P2 | Later. Until then, a free-text field holds extra contacts |

## Data

A new table, `clients`. A client is never deleted; archiving hides it.

| Column | Type | Notes |
|---|---|---|
| `id` | TEXT | `newId()` |
| `workshop_id` | TEXT | FK to `workshops`. `UNIQUE (workshop_id, id)`, for the composite foreign keys of the tables that name a client |
| `type` | TEXT | `individual` or `organization` (CHECK) |
| `name` | TEXT, not null | a person's full name or an organization's name, trimmed, 1–200 characters |
| `name_key` | TEXT, not null | `name` for search: lowercased, ё as е, spaces collapsed. The server computes it: SQLite's `lower()` folds only ASCII |
| `phone` | TEXT | the main phone, as typed |
| `phone_key` | TEXT | the phone's digits, for search and duplicates: a Russian number is kept as 11 digits starting with 7, so 8 (926) 123-45-67 and +7 926 123 45 67 are the same. Other numbers keep their digits as they are |
| `contacts` | TEXT | more phones, messengers or a contact person, as free text (CLI-006 is later) |
| `email` | TEXT | checked loosely: text, one @, text |
| `address` | TEXT | |
| `notes` | TEXT | |
| `archived_at` | INTEGER | when it was archived; null while active |
| `version` | INTEGER | optimistic concurrency |
| `created_at`, `updated_at` | INTEGER | server time, epoch milliseconds |

- **Indexes:** `(workshop_id, name_key)` and `(workshop_id, phone_key)`.
- **Length limits:** 2,000 characters for `contacts`, `address` and `notes`; 100 for `phone` and `email`.

## Rules

- **Required:** only the name. A walk-in may give no phone or email (spec §9.2: the other fields are optional).
- **Search (CLI-002):**
  - One query string matches clients whose `name_key` contains it, as typed and normalized like the name.
  - It also matches clients whose `phone_key` contains its digits, once it has at least 3 of them. So «петр», «Пётр», «926123» and «8 926 123» all find Пётр Иванов, +7 926 123-45-67.
  - The list is in name order and paged.
- **Possible duplicates (CLI-005):**
  - Creating a client, or changing its name or phone, checks the other active clients for the same `phone_key` or the same `name_key`.
  - A match isn't an error, since a family may share a phone. The server answers 409 `POSSIBLE_DUPLICATE` with the matches, and saves nothing.
  - The user then opens a match, or saves anyway: the same request with `confirmDuplicate: true`.
- **Archiving (CLI-001, spec §15 case 6):**
  - An archived client drops out of the default list, search and pickers, so no new document can name it.
  - Its card, vehicles and history stay as they are, and restoring brings it back.
  - Its vehicles aren't archived with it.
- **Concurrency:** an edit, an archive and a restore each carry the `version` the client read. A mismatch answers 409 `CONFLICT` and overwrites nothing.
- **Retries:** creating takes an `Idempotency-Key`, so the same create retried makes one client.
- **Audit:**
  - Creating, editing, archiving and restoring each write an `audit_log` entry in the same transaction, with the author and the time.
  - An edit records the names of the fields it changed, not their values: the audit log holds no copy of personal data (CLAUDE.md, Audit).

## Permissions

New catalog codes in `packages/domain/src/permissions.ts`:

| Code | Lets the user |
|---|---|
| `clients.read` | see the client list and cards |
| `clients.create` | create a client |
| `clients.edit` | edit a client |
| `clients.archive` | archive and restore a client |

| Preset | Codes |
|---|---|
| Owner | all |
| Receptionist | all four |
| Mechanic | `clients.read` |
| Seller/storekeeper | `clients.read`, `clients.create`: a sale may need a new client |
| Finance | `clients.read` |

## API

| Route | Requires | Does |
|---|---|---|
| `GET /api/v1/clients` | `clients.read` | The list. Query parameters: `query`, `archived` (`false` by default, `true` for the archive alone), `limit` (50 by default, at most 200) and `cursor` |
| `POST /api/v1/clients` | `clients.create` | Creates a client. Takes an `Idempotency-Key`; answers 409 `POSSIBLE_DUPLICATE` unless `confirmDuplicate` |
| `GET /api/v1/clients/{id}` | `clients.read` | The card, with the client's vehicles (their summaries, when the caller also holds `vehicles.read`) |
| `PATCH /api/v1/clients/{id}` | `clients.edit` | Changes the fields sent, with `version`; 409 `POSSIBLE_DUPLICATE` as on create |
| `POST /api/v1/clients/{id}/archive` | `clients.archive` | Archives, with `version` |
| `POST /api/v1/clients/{id}/restore` | `clients.archive` | Restores, with `version` |

An unknown id, or a client of another workshop, is 404 `NOT_FOUND`.

## Web

- **«Клиенты», the list:**
  - the search field «Поиск по имени или телефону»;
  - the switch «Архив»;
  - the button «Новый клиент».
  - Rows show the name, the phone, «Организация» for an organization, and the number of vehicles. At 360 px the rows become cards.
- **The client card:**
  - the name, the type, the phone as a `tel:` link, and the email;
  - the sections «Контакты», «Адрес» and «Заметки»;
  - the section «Техника», with the button «Добавить технику»;
  - «Заказ-наряды», once they exist;
  - the actions «Изменить» and «В архив», or «Вернуть из архива».
  - An archived client's card says «Клиент в архиве».
- **The form, for creating and editing:**
  - «Тип»: «Частное лицо» or «Организация»;
  - «ФИО», or «Название» for an organization;
  - «Телефон», «Другие контакты», «Эл. почта», «Адрес» and «Заметки»;
  - «Сохранить» and «Отмена».
- **The duplicate dialog:**
  - «Похоже, такой клиент уже есть», listing the matches with their phones;
  - «Открыть» on each match;
  - «Всё равно сохранить».
- **Archiving asks first:** «Перенести клиента в архив? Он пропадёт из поиска, а история сохранится.»
- **Errors:**
  - A network error keeps what was typed: «Не удалось сохранить: нет связи с сервером» (spec §15 case 11).
  - A conflict: «Клиента уже изменили. Обновите страницу, чтобы увидеть изменения.»

## App

In R1 the app reaches clients only through work orders: the client of a work order shows read-only, with its name and a button to call its phone. Creating and editing clients stays in the browser in R1.

## Acceptance criteria

1. **Create:** Given a user with `clients.create`, when they create a client with only a name, then it is in the list and on its card, and `audit_log` has an entry with them as the author.
2. **Search:** Given Пётр Иванов with the phone +7 926 123-45-67, when someone searches «иванов», «петр», «926123» or «8 926 123», then he is found.
3. **Duplicate:**
   - Given an active client whose phone is +7 926 123-45-67, when someone creates a client with the phone 8 (926) 123-45-67, then the server answers 409 `POSSIBLE_DUPLICATE` listing the first client, and saves nothing.
   - When they send it again with `confirmDuplicate: true`, then it is saved.
4. **Conflict:** Given two users who opened the same client at version 3, when the first saves and then the second saves, then the second gets 409 `CONFLICT` and the first's change stays.
5. **Archive:**
   - Given an archived client, then the default list and search leave it out, and the archive shows it.
   - Its card still shows its vehicles, and restoring it brings it back.
   - Once work orders exist, its work orders stay intact (spec §15 case 6).
6. **Retry:** Given a create that timed out on the client's side, when it is sent again with the same `Idempotency-Key`, then one client exists, and both answers are the same.
7. **Permissions:** Given a user without `clients.read`, when they call `GET /api/v1/clients`, then they get 403 `FORBIDDEN`. The permission matrix covers every route.
8. **Network error:** Given the server is unreachable when the form is saved, then the form keeps its input and says nothing was saved (spec §15 case 11).
9. **Another workshop:** Given a client of another workshop in the database, then no route returns it or changes it (spec §15 case 2).

## Later

- Contact persons for an organization (CLI-006).
- Merging two clients found to be the same.
- The sales (R2) and storage (R3) sections of the card.
