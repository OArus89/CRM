# Vehicles

The feature spec for spec §9.3 ([spec/modules/vehicles.md](../spec/modules/vehicles.md)) in release R1, with the reading rules of spec §6. Agent-workflow §3 says what a feature spec covers; the owner may revise any choice here, and the PR that changes one updates this file.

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

R1 has no way to delete a vehicle; archiving hides one.

| Column | Type | Notes |
|---|---|---|
| `id` | TEXT | `newId()` |
| `workshop_id` | TEXT | FK to `workshops`. `UNIQUE (workshop_id, id)` |
| `client_id` | TEXT, not null | the current client: FK `(workshop_id, client_id)` to `clients (workshop_id, id)` |
| `category` | TEXT, not null | a code from the list of categories (see below): `motorcycle`, `scooter`, `atv`, `snowmobile` or `other` |
| `make` | TEXT | as typed, trimmed, at most 100 characters: Honda. See Rules for what is required |
| `model` | TEXT | CB500X; at most 100 characters |
| `title_key` | TEXT, not null | make and model for search and order: lowercased, ё as е, spaces collapsed. The server computes it, since SQLite's `lower()` and `LIKE` fold only ASCII |
| `year` | INTEGER | from 1900 to next year |
| `vin` | TEXT | the VIN or frame number as typed, uppercased, at most 50 characters |
| `vin_key` | TEXT | `vin` for search and duplicates: only its letters and digits, with the 12 Cyrillic letters that look like Latin ones (А В Е К М Н О Р С Т У Х) made Latin, since a VIN has only Latin letters. Null when it has none |
| `registration` | TEXT | the registration number as typed, uppercased, at most 20 characters |
| `registration_key` | TEXT | `registration` for search: only its letters and digits, with the Latin letters that look like the 12 Cyrillic letters of Russian plates made Cyrillic, so a plate typed in either script matches. Null when it has none |
| `engine_cc` | INTEGER | engine displacement in cm³, 1 to 10,000 |
| `color` | TEXT | at most 50 characters |
| `mileage_unit` | TEXT, not null | `km` (the default) or `mi`: the unit of the vehicle's odometer (CHECK) |
| `notes` | TEXT | at most 2,000 characters |
| `archived_at` | INTEGER | when it was archived; null while active |
| `version` | INTEGER | optimistic concurrency |
| `created_at`, `updated_at` | INTEGER | server time, epoch milliseconds |

- **Indexes:** `(workshop_id, client_id)`, `(workshop_id, title_key, id)`, `(workshop_id, vin_key)` and `(workshop_id, registration_key)`.
- **Status:** spec §9.3 lists a status among the fields without naming any. For a client's vehicle, R1 has active and archived. A vehicle in the workshop or in storage shows that through its open work order or storage contract, not a status of its own.
- **Categories:**
  - Spec §9.3 calls the list extensible. R1 keeps it as code in `packages/domain`, with the Russian names in the catalog.
  - The database has no CHECK on `category`, so a category added later needs no rebuild of the table. The server accepts only codes of the list.
  - Responses give `category` as a plain string. A client shows a code it doesn't know as «Другое».
  - A list the owner edits can replace the code one if workshops need it.

### `vehicle_readings`

Append-only: triggers refuse UPDATE and DELETE (spec §6: "their history is not overwritten").

| Column | Type | Notes |
|---|---|---|
| `id` | TEXT | `newId()` |
| `workshop_id` | TEXT | FK to `workshops` |
| `vehicle_id` | TEXT, not null | FK `(workshop_id, vehicle_id)` to `vehicles` |
| `type` | TEXT, not null | `mileage` or `engine_hours` (CHECK) |
| `value` | INTEGER, not null | mileage in whole units of `unit`; engine hours in tenths of an hour (123.4 h is 1234). Not negative |
| `unit` | TEXT, not null | `km` or `mi` for mileage, `h` for engine hours (CHECK on the pair). The server sets it: the vehicle's `mileage_unit` at the time of entry for mileage, `h` for engine hours |
| `taken_on` | TEXT, not null | the date of the reading, `YYYY-MM-DD`, in the workshop's timezone |
| `source_type` | TEXT, not null | `manual` in R1. Work orders and storage contracts add their own |
| `source_id` | TEXT | the document the reading came from, once there are such sources. No foreign key, as in `audit_log`, so that adding a source never rebuilds the table and drops its triggers |
| `reason` | TEXT | why a reading breaks the order of its history; required then (see Rules) |
| `author_id` | TEXT, not null | the user who entered it: FK `(workshop_id, author_id)` to `users` |
| `created_at` | INTEGER, not null | server time |

- **The order of a history:** readings of one vehicle, type and unit are in the order (`taken_on`, `created_at`, `id`). Several readings can share a date, and one entered later comes after the others of that date. This order decides which reading comes before and after another, which is the newest, and how the history is listed.
- **Index:** `(workshop_id, vehicle_id, type, taken_on, created_at)`.

## Rules

- **Required:**
  - Only the client, the category and the make.
  - Spec §19 Q15 leaves open which fields are required at intake for each kind of vehicle (architecture O12). So the rule is the use case's, not the database's: every other column allows null, and requiring more later needs no rebuild of the table.
- **The client:**
  - A vehicle is created for an active client, and can be moved only to an active one:
    - a client the workshop doesn't have answers 422 `CLIENT_NOT_FOUND`;
    - an archived one answers 422 `CLIENT_ARCHIVED`.
  - Moving it is an edit of `client_id`, which the audit log records with the old and the new client's ids.
  - A work order keeps the client it was made for, so a vehicle's old work orders stay with its old owner (architecture §9, Client–vehicle check).
- **Search (VEH-003):** one query string finds a vehicle in any of three ways.
  - **By VIN or frame number:** the query, normalized as `vin_key` is, has at least 3 characters, and is found in `vin_key`.
  - **By registration number:** the query, normalized as `registration_key` is, has at least 3 characters, and is found in `registration_key`.
  - **By make and model:** every word of the query, normalized as `title_key` is, is found in `title_key`. So «cb500», «honda cb» and «урал» find a Honda CB500X and an Урал.
  - The minimum of 3 (`VEHICLE_KEY_QUERY_MIN_LENGTH` in `packages/domain`) keeps a query of one or two characters, which most VINs and plates hold, from listing nearly every vehicle. Words of the make and model have no minimum.
  - The list is in `title_key` order, and paged as for clients.
- **VIN check:**
  - A value whose letters and digits, as `vin_key` keeps them, are 17 characters is checked as a VIN (architecture §14), so spaces typed inside it don't skip the check. If it has I, O or Q, or a wrong check digit, the form warns, and never refuses: the check digit is mandatory only for North American VINs.
  - Any other length is a frame number, and gets no check.
  - The check is a pure function in `packages/domain`.
- **Duplicate VIN (CLAUDE.md, Uniqueness: a warning):**
  - **What counts:** another vehicle, active or archived, with the same `vin_key`.
  - **The check route:** the form asks it before saving, and shows each match with its client. The user opens a match or saves anyway.
  - **The backstop:** a create, or an edit that changes the VIN, still checks in its transaction. Without `confirmDuplicate: true`, a match answers 409 `POSSIBLE_DUPLICATE`, with no list, and saves nothing.
- **Readings (VEH-004, VEH-005, spec §6):**
  - **Separate histories:** mileage and engine hours are separate histories. A vehicle may have one, both or neither.
  - **Order:** a new reading is compared with its neighbours in the order of its history, so that an older reading can be entered later. The reading before it is the last one dated on or before its date, and the reading after it is the first one dated after. Readings aren't corrected in R1, so a mistyped one stays in the history, and a reading it makes look out of order needs `readings.lower` and a reason.
  - **Out of order:** a reading lower than the one before it, or higher than the one after it, needs the permission `readings.lower` and a reason:
    - without the permission, 403 `FORBIDDEN`;
    - without a reason, 422 `REASON_REQUIRED`.
  - A reading equal to its neighbour is in order.
  - **No edits:** a reading is never edited. A wrong one is followed by a correct one, with a reason if it is lower.
  - **Dates:**
    - a reading's date can't be later than today in the workshop's timezone: 422 `READING_DATE_IN_FUTURE`;
    - nor earlier than 1900-01-01, the first day of the earliest model year (`VEHICLE_YEAR_MIN`), nor a day the calendar doesn't have, such as 2026-02-30: 400 `VALIDATION_FAILED`, as for a request the schema refuses, so nothing is kept for its `Idempotency-Key`.
  - **Archived vehicles:** one takes no readings: 422 `VEHICLE_ARCHIVED`.
  - **Retries:** adding a reading takes an `Idempotency-Key`, so the app's upload queue (later in R1) can retry it.
- **Mileage unit:**
  - While a vehicle has no mileage reading, `vehicles.edit` changes its `mileage_unit` freely.
  - After that, a change needs `readings.lower` and a reason, like a reading out of order. It fixes a unit chosen wrongly, or follows a replaced instrument cluster. The reason goes into the audit entry of the change.
  - Readings keep their own `unit`. A history is compared within one unit, so the new unit starts a history of its own.
  - A new reading is in the vehicle's current unit. An older one taken in the former unit is entered converted.
  - The newest mileage reading, on the card and in the list, is the newest in the current unit. The history shows every reading with its unit.
- **Archiving:**
  - An archived vehicle drops out of the default list, search, scanning and pickers. Its card and history stay, and restoring brings it back.
  - It can't be edited (422 `VEHICLE_ARCHIVED`); it is restored first.
  - Archiving one that is already archived, or restoring one that is active, answers with the vehicle as it is, whatever its version.
- **Concurrency:** edits, archiving and restoring carry the `version` the vehicle read. A mismatch answers 409 `CONFLICT`.
- **Retries of a create:** as for [clients](clients.md): a required `Idempotency-Key`, the duplicate check inside `postOnce`, and only the new id kept in `operations`. The request `postOnce` compares leaves out `confirmDuplicate`, so a create whose answer was lost, sent again confirmed with the same key, gets the vehicle it made, not 422 `IDEMPOTENCY_KEY_REUSED`.
- **Audit:**
  - Each change writes an `audit_log` entry in its transaction, with the author and the time.
  - `client_id`, `category`, `make`, `model`, `year`, `engine_cc`, `color`, `mileage_unit` and the archive state are recorded with their values, and a change of the unit with its reason.
  - `vin`, `registration` and `notes` are recorded by name only, as `[null, null]`, since a VIN or a plate leads to a person.
  - A reading's entry holds its type, value, unit, date and whether it came with a reason.

## Permissions

New catalog codes:

| Code | Lets the user |
|---|---|
| `vehicles.read` | see the vehicle list and cards, with their readings, and duplicate VINs |
| `vehicles.create` | create a vehicle |
| `vehicles.edit` | edit a vehicle, including moving it to another client |
| `vehicles.archive` | archive and restore a vehicle |
| `readings.create` | add a mileage or engine-hours reading that keeps its history in order |
| `readings.lower` | add a reading out of order: lower than the one before it or higher than the one after it, with a reason; and change the mileage unit of a vehicle with mileage readings (spec §6) |

| Preset | Codes |
|---|---|
| Owner | all |
| Receptionist | `vehicles.read`, `vehicles.create`, `vehicles.edit`, `vehicles.archive`, `readings.create` |
| Mechanic | `vehicles.read`, `readings.create`: the mechanic has the vehicle in front of them, scans its label, and records readings at maintenance (spec §5) |
| Seller/storekeeper | `vehicles.read`: which parts fit a client's vehicle |
| Finance | `vehicles.read` |

- **`readings.lower`:** the owner's alone by default. A permission set the workshop makes can hold it too.
- **What that costs:** a reading typed with a digit too many makes every later reading out of order until the owner enters a correct one with a reason. A workshop that finds this too strict gives the receptionist a set with `readings.lower`.

## API

| Route | Requires | Does |
|---|---|---|
| `GET /api/v1/vehicles` | `vehicles.read` | The list. Query parameters: `query`, `clientId`, `archived`, `limit` and `cursor`, as for clients. Each row has the newest reading of each type, and the client's name when the caller holds `clients.read` |
| `POST /api/v1/vehicles/duplicates` | `vehicles.read` | The vehicles with the `vin` given, with an optional `exceptVehicleId` for an edit: `{ matches: [{ id, title, vin, archived, clientName }] }`, where `clientName` is its client's name with `clients.read` and null without |
| `POST /api/v1/vehicles` | `vehicles.create` | Creates a vehicle. Requires an `Idempotency-Key`; 409 `POSSIBLE_DUPLICATE` unless `confirmDuplicate` |
| `GET /api/v1/vehicles/{vehicleId}` | `vehicles.read` | The card: the fields, the newest reading of each type, and the client's summary with `clients.read` |
| `PATCH /api/v1/vehicles/{vehicleId}` | `vehicles.edit`, and `readings.lower` to change the unit after mileage readings | Changes the fields sent, with `version`, `confirmDuplicate` as on create, and `reason` for the unit |
| `POST /api/v1/vehicles/{vehicleId}/archive` | `vehicles.archive` | Archives, with `version` |
| `POST /api/v1/vehicles/{vehicleId}/restore` | `vehicles.archive` | Restores, with `version` |
| `GET /api/v1/vehicles/{vehicleId}/readings` | `vehicles.read` | The reading history, newest first in the order of the history, with each reading's author |
| `POST /api/v1/vehicles/{vehicleId}/readings` | `readings.create`, and `readings.lower` for a reading out of order | Adds a reading: `type`, `value`, `takenOn` and an optional `reason`. Requires an `Idempotency-Key` |

- **Scanning (`POST /api/v1/scan/resolve`):**
  - It resolves a workshop label `MS1:vehicle:<id>` to its vehicle.
  - It also looks up any other scanned code by an exact match of its `vin_key`, since a frame number is seldom 17 characters long and comes back as a barcode. Duplicate VINs are allowed, so a code can match several vehicles, and the web and the app list them to choose from.
  - Each match's title is the make, model and year.
  - It leaves out archived vehicles, and every vehicle for a caller without `vehicles.read`.
- **Errors:** an unknown id, or a vehicle of another workshop, is 404 `NOT_FOUND`. New error codes: `CLIENT_NOT_FOUND`, `VEHICLE_ARCHIVED`, `REASON_REQUIRED` and `READING_DATE_IN_FUTURE`, all 422, with `POSSIBLE_DUPLICATE`, `CLIENT_ARCHIVED` and `IDEMPOTENCY_KEY_REUSED` from [clients](clients.md).

## Web

- **«Техника», the list:**
  - the search field «VIN, госномер, марка или модель»;
  - the switch «Архив»;
  - the button «Добавить технику».
  - Rows show the make, model and year, the VIN, the registration number, the client, and the newest reading. At 360 px the rows become cards.
  - While the list asks the server for its rows, for another search, after a change or on coming back to the window, the rows shown stay, dimmed, and they, or the text that there are none, are marked busy for screen readers.
  - If reading them again fails, they stay, no longer dimmed, under «Не удалось загрузить список техники заново. Возможно, он устарел.» with «Повторить», which says «Загрузка…» while it reads them again; a screen reader hears each failure anew. Below the rows, the same words and «Повторить» take the place of «Показать ещё» until the rows are read again. A retry that goes through takes the focus from the notice, which goes, to the list.
  - «Показать ещё» and «Повторить» wait, while the rows are read, without being disabled, so that a keyboard on them keeps its place.
- **The vehicle card:**
  - the title «Honda CB500X, 2021», then «Категория», «VIN/номер рамы», «Госномер», «Объём двигателя», «Цвет» and «Заметки»;
  - the client, as a link to its card.
  - **«Показания»:**
    - the newest of each type: «Пробег: 12 345 км, 01.12.2026», «Моточасы: 123,4 ч, 01.12.2026»;
    - the button «Внести показание»;
    - the history, with the date, the value and its unit, who entered it and any reason.
  - «История обслуживания», once work orders exist.
  - The actions «Изменить» and «В архив», or «Вернуть из архива».
  - An archived vehicle's card says «Техника в архиве» and offers only «Вернуть из архива».
- **The form:**
  - «Клиент», a search picker, filled in when the form opens from a client's card;
  - «Категория»: «Мотоцикл», «Скутер/мопед», «Квадроцикл», «Снегоход» or «Другое»;
  - «Марка», «Модель», «Год выпуска» and «VIN/номер рамы»:
    - a 17-character value with I, O or Q: «В VIN не бывает букв I, O и Q. Проверьте номер»;
    - a wrong check digit: «Контрольная цифра VIN не сходится. Для техники не из Северной Америки это нормально»;
  - «Госномер», «Объём двигателя, см³», «Цвет», «Единицы пробега» («км» or «мили») and «Заметки».
  - Changing «Единицы пробега» after mileage readings asks for «Причина», and says «Прежние показания останутся в своих единицах». Without the permission: «Нет права менять единицы пробега, когда уже есть показания. Обратитесь к владельцу».
  - A client archived while the form is open: «Клиента перенесли в архив. Выберите другого или верните его из архива».
  - It works at 360 px, in one column.
  - Saving with errors moves the focus to the first field that has one, «Причина» too when the server asks for it.
- **The reading dialog:**
  - «Показание»: «Пробег» or «Моточасы»;
  - «Значение»;
  - «Дата», today in the workshop's timezone by default. A later date: «Дата показания не может быть позже сегодняшней».
  - A lower value: «Это меньше предыдущего показания (12 345 км, 01.12.2026). Укажите причину», with the field «Причина».
  - A higher value than a later one: «Это больше следующего показания (12 345 км, 01.12.2026). Укажите причину».
  - Without the permission: «Нет права вносить такое показание. Обратитесь к владельцу».
  - A vehicle archived while the dialog is open: «Технику перенесли в архив. Сначала верните её».
  - Saving with errors moves the focus to the first field that has one: «Значение», «Дата» or «Причина».
- **Duplicate VIN:** «Техника с таким VIN уже есть», listing the matches with their clients and «в архиве» beside an archived one, «Открыть» on each, and «Всё равно сохранить».
- **Scanning with a USB scanner:**
  - A scanned `MS1:vehicle:` label or VIN opens the vehicle, or lists the matches.
  - On a form, or with a dialog open, a scan never drops what was typed: the banner offers the vehicle with «Открыть» instead of opening it.
  - A VIN that matches nothing offers «Добавить технику», with the VIN filled in (architecture §14), except on a form.
- **Archiving asks first:** «Перенести технику в архив? Она пропадёт из поиска, а история сохранится.»
- **Errors:**
  - A network error, or a save that has no answer within 30 s (architecture §12), keeps the input, in the form and in the reading dialog, as for clients, with the same words: «Нет связи с сервером: неизвестно, сохранилось ли. Нажмите «Сохранить» ещё раз, ничего не меняя, — копии не будет.»
  - A conflict: «Карточку техники уже изменили. Загрузите её заново и повторите правку.», with the button «Загрузить заново».
  - A save that changes nothing still asks the server, sending the `version` alone, as for clients. If the vehicle changed meanwhile, it gets the conflict; if the vehicle was archived meanwhile, «Технику перенесли в архив. Верните её из архива, чтобы изменить.»

## App

- **Scanning:** in R1 a scanned VIN label or `MS1:vehicle:` label opens the vehicle, read-only, with its client when the user holds `clients.read`, and its newest readings. Several matches are listed to choose from.
- **A VIN that matches nothing:** the app says «Техника с таким VIN не найдена». Creating vehicles stays in the browser in R1.
- **Readings:** the app adds them within work orders, with the mobile workspace later in R1. The generated Kotlin client sends the `Idempotency-Key` as a header parameter, which the contracts PR teaches its generator.

## Labels

Nothing in R1 prints a vehicle's `MS1:vehicle:` label yet. Labels print on A4 sticker sheets from a PC (architecture O7), which comes with the storage module's labels in R3, or sooner if the owner asks.

## Acceptance criteria

1. **Create:** Given an active client, when a user with `vehicles.create` adds a vehicle to it, then the vehicle is in the list and on the client's card (CLI-003), and `audit_log` has an entry without its VIN or plate.
2. **Search:**
   - Given a vehicle with the VIN JH2PC40A0XM000001 and the registration «1234 АВ 77» typed in Cyrillic, when someone searches «xm000001», «jh2 pc40», «1234-ab-77» or «1234ab77» typed in Latin letters, then it is found.
   - «honda cb» finds a Honda CB500X, and «урал» finds an «Урал».
   - The list puts «honda», «Honda» and «HONDA» together, before «Yamaha».
3. **Duplicate VIN:**
   - Given an archived vehicle with a VIN, when the duplicate check gets the same VIN written with spaces, then it returns that vehicle, marked archived.
   - When the create is sent without confirming, then the server answers 409 `POSSIBLE_DUPLICATE` and saves nothing.
   - When it is sent again with `confirmDuplicate: true`, then it is saved.
4. **Readings in order:**
   - Given a mileage history of 10,000 km on 01.11.2026 and 12,345 km on 01.12.2026, when a user with `readings.create` adds 11,000 km dated 15.11.2026, then it is saved without a reason: it fits between the two.
   - When they add 12,345 km dated 05.12.2026, then it is saved: equal is in order.
   - Given no engine hours, when they add engine hours 50.0, then it is saved: mileage and engine hours are separate histories.
5. **Readings out of order:**
   - Given that history, when a user without `readings.lower` adds 12,000 km dated today, then they get 403 `FORBIDDEN`.
   - When they add 13,000 km dated 20.11.2026, which is higher than 12,345 km on 01.12.2026, then they get 403 `FORBIDDEN` too.
   - With `readings.lower` and no reason, they get 422 `REASON_REQUIRED`. With both, it is saved with its reason.
   - Given two readings on one date, the later-entered one is the one before a new reading of that date.
6. **Reading dates and the archive:**
   - Given any vehicle, when a reading is dated tomorrow in the workshop's timezone, then it gets 422 `READING_DATE_IN_FUTURE`.
   - Given an archived vehicle, a reading gets 422 `VEHICLE_ARCHIVED`.
   - The history keeps every reading, and the database refuses an UPDATE or a DELETE of one.
7. **A retried reading:** Given a reading sent with an `Idempotency-Key` whose answer was lost, when it is sent again with that key, then the history holds it once.
8. **Mileage unit:**
   - Given a vehicle with no mileage reading, when a user with `vehicles.edit` changes its unit to miles, then it is saved.
   - Given one with mileage readings in km, when a user without `readings.lower` changes it, then they get 403 `FORBIDDEN`. With the permission and a reason, it is saved, and the km readings keep km.
9. **Another client:**
   - Given a vehicle of client A, when a user moves it to client B, then the card shows B, and the audit log records A, B, the author and the time. Once work orders exist, A's old work orders still show A.
   - When they move it to an archived client instead, then they get 422 `CLIENT_ARCHIVED`.
   - Given an archived client, when a user creates a vehicle for it, then they get 422 `CLIENT_ARCHIVED`.
10. **Scanning:**
    - Given a vehicle with the VIN JH2PC40A0XM000001, when the app scans that VIN, then `scan/resolve` returns the vehicle, and the app opens its card.
    - Given a vehicle with a 12-character frame number, when it is scanned, then it is found too.
    - Given two vehicles with one VIN, the app lists both.
    - An unknown VIN returns no matches, and the web offers to add a vehicle with it.
11. **Tenancy:**
    - Given a client of another workshop, when a vehicle is created naming it, then the answer is 422 `CLIENT_NOT_FOUND`; the composite foreign key would refuse it anyway.
    - Given a vehicle of another workshop, when any route names it, then the answer is 404 `NOT_FOUND`, and it is never in a list, a scan or among duplicates.
12. **Permissions:** Given a user without `vehicles.read`, when they call `GET /api/v1/vehicles`, a vehicle's card, its readings or the duplicate check, then they get 403 `FORBIDDEN`; `scan/resolve` answers them with no vehicle matches. The permission matrix covers every route.
13. **Conflict:** Given two users who opened the same vehicle at one version, when both save, then the second gets 409 `CONFLICT`, and the first's change stays.
14. **Network error:** Given the server is unreachable when the vehicle form or the reading dialog is saved, then it keeps its input, never says it saved, and says it can't tell whether it was saved (spec §15 case 11).
15. **A save without changes:** Given a vehicle changed or archived since the edit form read it, even by the user's own save whose answer was lost, when the form is saved with nothing changed, then it sends the `version` alone, and shows the conflict or that the vehicle is archived, never the card as saved (spec §15 case 11).

## Later

- Photos and documents (VEH-006), with spec §9.14.
- Owner history on the card (VEH-008).
- A list of categories the owner edits, if workshops need one.
- Readings from work orders and storage contracts, with their sources.
- Printing a vehicle's label.
