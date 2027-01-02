# Vehicles

The feature spec for spec §9.3 ([spec/modules/vehicles.md](../spec/modules/vehicles.md)) in release R1, with the readings of spec §6. Agent-workflow §3 says what a feature spec covers; the owner may revise any choice here, and the PR that changes one updates this file.

These are the clients' own vehicles. The workshop's vehicles for sale are another module, `vehicle_stock`, in R3.

## Scope

| ID | Requirement | Priority | In R1 |
|---|---|---|---|
| VEH-001 | Creating/editing the vehicle card | P0 | Yes |
| VEH-002 | Link to a client | P0 | Yes: every vehicle has a current client |
| VEH-003 | Search by VIN/frame number/registration number/make/model | P0 | Yes |
| VEH-004 | Separate mileage and engine hours | P0 | Yes |
| VEH-005 | History of readings | P1 | Yes: readings are append-only from the start, so showing them costs little |
| VEH-006 | Photos and documents | P1 | With photos and documents (spec §9.14), later in R1 |
| VEH-007 | Service and sales history | P0 | Work orders, once they land in R1. Sales come in R2 |
| VEH-008 | History of owners | P2 | Later. R1 records each change of the current client in the audit log, from which it can be built |

## Data

### `vehicles`

A vehicle is never deleted; archiving hides it.

| Column | Type | Notes |
|---|---|---|
| `id` | TEXT | `newId()` |
| `workshop_id` | TEXT | FK to `workshops`. `UNIQUE (workshop_id, id)` |
| `client_id` | TEXT, not null | the current client: FK `(workshop_id, client_id)` to `clients (workshop_id, id)` |
| `category` | TEXT, not null | `motorcycle`, `scooter`, `atv`, `snowmobile` or `other` (CHECK) |
| `make` | TEXT, not null | as typed, trimmed: Honda |
| `model` | TEXT | CB500X |
| `year` | INTEGER | 1900 to next year |
| `vin` | TEXT | the VIN or frame number as typed, uppercased |
| `vin_key` | TEXT | `vin` for search and duplicates: no spaces or dashes, and Cyrillic letters that look like Latin ones made Latin, since a VIN has only Latin letters |
| `registration` | TEXT | the registration number as typed, uppercased |
| `registration_key` | TEXT | `registration` for search: no spaces. The Latin letters that look like the 12 Cyrillic letters of Russian plates (A B E K M H O P C T Y X) become those Cyrillic letters, so a plate typed in either script matches |
| `engine_cc` | INTEGER | engine displacement in cm³ |
| `color` | TEXT | |
| `mileage_unit` | TEXT, not null | `km` (the default) or `mi`: the unit of the vehicle's odometer |
| `notes` | TEXT | |
| `archived_at` | INTEGER | when it was archived; null while active |
| `version` | INTEGER | optimistic concurrency |
| `created_at`, `updated_at` | INTEGER | server time, epoch milliseconds |

- **Indexes:** `(workshop_id, client_id)`, `(workshop_id, vin_key)`, `(workshop_id, registration_key)` and `(workshop_id, make, model)`.
- **Status:** spec §9.3 lists a status among the fields without naming any. For a client's vehicle, R1 has active and archived. A vehicle in the workshop or in storage shows that through its open work order or storage contract, not a status of its own.
- **Categories:** spec §9.3 calls the list extensible. R1 keeps it in code, with the Russian names in the catalog, and a release adds a category. An owner-editable list can replace it if workshops need one.

### `vehicle_readings`

Append-only: triggers refuse UPDATE and DELETE (spec §6: "their history is not overwritten").

| Column | Type | Notes |
|---|---|---|
| `id` | TEXT | `newId()` |
| `workshop_id` | TEXT | FK to `workshops` |
| `vehicle_id` | TEXT, not null | FK `(workshop_id, vehicle_id)` to `vehicles` |
| `type` | TEXT, not null | `mileage` or `engine_hours` (CHECK) |
| `value` | INTEGER, not null | mileage in whole units of `unit`; engine hours in tenths of an hour (123.4 h is 1234). Not negative |
| `unit` | TEXT, not null | `km` or `mi` for mileage, `h` for engine hours (CHECK on the pair) |
| `taken_on` | TEXT, not null | the date of the reading, `YYYY-MM-DD`, in the workshop's timezone |
| `source` | TEXT, not null | `manual` in R1. Work orders and storage contracts add their own sources, and a column naming the document |
| `reason` | TEXT | why a reading is lower than the one before it; required then (see Rules) |
| `author_id` | TEXT, not null | the user who entered it: FK `(workshop_id, author_id)` to `users` |
| `created_at` | INTEGER, not null | server time |

- **Index:** `(workshop_id, vehicle_id, type, created_at)`.

## Rules

- **The client:**
  - A vehicle is created for an active client.
  - Moving it to another client is an edit of `client_id`, which the audit log records with the old and the new client's ids.
  - A work order keeps the client it was made for, so a vehicle's old work orders stay with its old owner (architecture §9, Client–vehicle check).
- **Search (VEH-003):**
  - One query string matches a vehicle when `vin_key` or `registration_key` contains it, normalized as that key is.
  - It also matches when its words are found in make and model, whatever their case: «cb500» and «honda cb» find a Honda CB500X.
  - The list is in make and model order, and paged.
- **Duplicate VIN:**
  - Creating a vehicle, or changing its VIN, to a `vin_key` another active vehicle already has answers 409 `POSSIBLE_DUPLICATE` with that vehicle and its client. Nothing is saved.
  - `confirmDuplicate: true` saves it anyway (CLAUDE.md, Uniqueness: a duplicate VIN produces a warning).
- **Readings (VEH-004, VEH-005, spec §6):**
  - Mileage and engine hours are separate histories. A vehicle may have one, both or neither.
  - A reading is compared with the others of its type and unit by date, so that an older one can be entered later.
  - A reading that breaks the order of its history needs the permission `readings.lower` and a reason. That is a reading lower than the last one dated on or before it, or higher than the first one dated after it:
    - without the permission, 403 `FORBIDDEN`;
    - without a reason, 422 `READING_REASON_REQUIRED`.
  - A reading is never edited. A wrong one is followed by a correct one, lower if need be, with a reason.
  - A reading's date can't be in the future.
- **Mileage unit:** `mileage_unit` can be changed only while the vehicle has no mileage reading, so that one history never mixes units.
- **Archiving, concurrency, retries and audit:** as for [clients](clients.md).
  - Creating a vehicle and adding a reading each take an `Idempotency-Key`.
  - Edits, archiving and restoring carry `version`.
  - A reading's audit entry holds its type and value, which are no personal data.

## Permissions

New catalog codes:

| Code | Lets the user |
|---|---|
| `vehicles.read` | see the vehicle list and cards, with their readings |
| `vehicles.create` | create a vehicle |
| `vehicles.edit` | edit a vehicle, including moving it to another client |
| `vehicles.archive` | archive and restore a vehicle |
| `readings.create` | add a mileage or engine-hours reading |
| `readings.lower` | add a reading lower than the one before it, with a reason (spec §6) |

| Preset | Codes |
|---|---|
| Owner | all |
| Receptionist | `vehicles.*`, `readings.create` |
| Mechanic | `vehicles.read`, `readings.create` |
| Seller/storekeeper | `vehicles.read` |
| Finance | `vehicles.read` |

`readings.lower` is the owner's alone by default. A permission set the workshop makes can hold it too.

## API

| Route | Requires | Does |
|---|---|---|
| `GET /api/v1/vehicles` | `vehicles.read` | The list. Query parameters: `query`, `clientId`, `archived`, `limit` and `cursor`, as for clients. Each row has the client's name when the caller holds `clients.read`, and the newest reading of each type |
| `POST /api/v1/vehicles` | `vehicles.create` | Creates a vehicle. Takes an `Idempotency-Key`; 409 `POSSIBLE_DUPLICATE` unless `confirmDuplicate` |
| `GET /api/v1/vehicles/{id}` | `vehicles.read` | The card: the fields, the client's summary (with `clients.read`), and the newest reading of each type |
| `PATCH /api/v1/vehicles/{id}` | `vehicles.edit` | Changes the fields sent, with `version` |
| `POST /api/v1/vehicles/{id}/archive` | `vehicles.archive` | Archives, with `version` |
| `POST /api/v1/vehicles/{id}/restore` | `vehicles.archive` | Restores, with `version` |
| `GET /api/v1/vehicles/{id}/readings` | `vehicles.read` | The reading history, newest first, with each reading's author |
| `POST /api/v1/vehicles/{id}/readings` | `readings.create`, and `readings.lower` for a lower reading | Adds a reading. Takes an `Idempotency-Key` |

- **Scanning:** `POST /api/v1/scan/resolve` resolves a workshop label `MS1:vehicle:<id>`, and a scanned VIN or frame number through `vin_key`, to its vehicles. Its title is the make, model and year. It leaves out the vehicles of a caller without `vehicles.read`.
- **Errors:** an unknown id, or a vehicle of another workshop, is 404 `NOT_FOUND`.

## Web

- **«Техника», the list:**
  - the search field «VIN, госномер, марка или модель»;
  - the switch «Архив»;
  - the button «Добавить технику».
  - Rows show the make, model and year, the VIN, the registration number, the client, and the newest reading.
- **The vehicle card:**
  - the title «Honda CB500X, 2021», then «Категория», «VIN/номер рамы», «Госномер», «Объём двигателя», «Цвет» and «Заметки»;
  - the client, as a link to its card.
  - **«Показания»:**
    - the newest of each type: «Пробег: 12 345 км, 01.12.2026», «Моточасы: 123,4 ч»;
    - the button «Внести показания»;
    - the history, with the date, the value, who entered it and any reason.
  - «История обслуживания», once work orders exist.
  - The actions «Изменить» and «В архив», or «Вернуть из архива».
- **The form:**
  - «Клиент», a search picker, filled in when the form opens from a client's card;
  - «Категория»: «Мотоцикл», «Скутер/мопед», «Квадроцикл», «Снегоход» or «Другое»;
  - «Марка», «Модель», «Год выпуска», «VIN/номер рамы», «Госномер», «Объём двигателя, см³», «Цвет», «Пробег в» («км» or «милях») and «Заметки».
- **The reading dialog:**
  - «Что вносим»: «Пробег» or «Моточасы»;
  - «Значение»;
  - «Дата», today by default.
  - For a lower value: «Это меньше прошлого показания (12 345 км, 01.12.2026). Укажите причину», with the field «Причина».
  - Without the permission: «Меньшее показание может внести только пользователь с особым правом».
- **Duplicate VIN:** «Техника с таким VIN уже есть», with the vehicle and its client, «Открыть» and «Всё равно сохранить».
- **Errors:** as for clients: a network error keeps the input, and a conflict asks to reload.

## App

In R1 a scanned VIN label or `MS1:vehicle:` label opens the vehicle, read-only, with its client and its newest readings. The app adds readings within work orders, with the mobile workspace later in R1.

## Acceptance criteria

1. **Create:** Given an active client, when a user with `vehicles.create` adds a vehicle to it, then the vehicle is in the list and on the client's card (CLI-003), and `audit_log` has an entry.
2. **Search:**
   - Given a vehicle with the VIN JH2PC40A0XM000001 and the registration «1234 АВ 77» typed in Cyrillic, when someone searches «xm000001», «jh2 pc40», or «1234ab77» typed in Latin letters, then it is found.
   - «honda cb» finds a Honda CB500X.
3. **Duplicate VIN:** Given an active vehicle with a VIN, when someone creates another vehicle with the same VIN written with spaces, then the server answers 409 `POSSIBLE_DUPLICATE` with the first vehicle and saves nothing. With `confirmDuplicate: true`, it is saved.
4. **Readings:**
   - Given a mileage history ending at 12,345 km and no engine hours, when a user adds engine hours 50.0, then it is saved; mileage and engine hours are separate histories.
   - Given that history, when a user without `readings.lower` adds 12,000 km, then they get 403 `FORBIDDEN`. With `readings.lower` and no reason, they get 422 `READING_REASON_REQUIRED`. With both, it is saved with its reason.
   - The history keeps every reading, and the database refuses an UPDATE or a DELETE of one.
5. **Another client:** Given a vehicle of client A, when a user moves it to client B, then the card shows B, and the audit log records A, B, the author and the time. Once work orders exist, A's old work orders still show A.
6. **Scanning:** Given a vehicle with a VIN, when the app scans that VIN, then `scan/resolve` returns the vehicle and the app opens its card. An unknown VIN returns no matches.
7. **Tenancy and permissions:**
   - A vehicle can't name another workshop's client: the composite foreign key refuses it.
   - No route returns another workshop's vehicle.
   - The permission matrix covers every route.
8. **Conflict:** edits with a stale `version` get 409 `CONFLICT`, as for clients.

## Later

- Photos and documents (VEH-006), with spec §9.14.
- Owner history on the card (VEH-008).
- An owner-editable list of categories, if workshops need one.
- Readings from work orders and storage contracts, with their sources.
