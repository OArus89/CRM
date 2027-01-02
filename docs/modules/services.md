# Services (price list)

The feature spec for spec §9.5 ([spec/modules/price-list.md](../spec/modules/price-list.md)) in release R1. Agent-workflow §3 says what a feature spec covers; the owner may revise any choice here, and the PR that changes one updates this file.

## Scope

Spec §9.5 gives no requirement IDs. The price list serves WO-006, labor lines with a quantity and a price (P0), in work orders ([spec/modules/work-orders.md](../spec/modules/work-orders.md)).

| Requirement (spec §9.5) | Priority | In R1 |
|---|---|---|
| The catalog of services: name, category, description, base price, unit of measure and an active flag | P0, for WO-006 | Yes |
| The name and price copied into a work order line as a snapshot | P0 | Yes, by work orders. A line copies the unit too, since a service's unit can be edited. This module keeps the price list; a change to it never touches a line already made |
| Standard labor hours and actual time | P2 | Later |

## Data

A new table, `services`. Nothing is deleted: archiving takes a service out of use, and work orders keep their copies of it.

| Column | Type | Notes |
|---|---|---|
| `id` | TEXT | `newId()` |
| `workshop_id` | TEXT | FK to `workshops`. `UNIQUE (workshop_id, id)`, for the composite foreign keys of the tables that name a service, such as work order lines |
| `name` | TEXT, not null | one line (`singleLine`), 1–200 characters (CHECK `name <> ''`) |
| `name_key` | TEXT, not null | `name` for search, uniqueness and order, folded as `nameKey` folds a client's name |
| `category` | TEXT | free text, such as «ТО», «Двигатель» or «Шиномонтаж»: one line, up to 100 characters; null when none |
| `category_key` | TEXT, not null | `category` folded as `name_key` is, and `''` when there is none, so that uniqueness and the filter need no NULL handling |
| `description` | TEXT | up to 2,000 characters |
| `price` | INTEGER, not null | the base price in minor units (kopecks): 0 to 9,999,999,999, that is «99 999 999,99 ₽» (CHECK `price >= 0`) |
| `unit` | TEXT, not null | a code from the list of units (see Rules): `service`, `hour`, `piece` or `set` |
| `archived_at` | INTEGER | when it was archived; null while active |
| `version` | INTEGER | optimistic concurrency |
| `created_at`, `updated_at` | INTEGER | server time, epoch milliseconds |

- **Indexes:** `(workshop_id, name_key, id)` for the list. A unique index on `(workshop_id, category_key, name_key)` over the active services alone (`WHERE archived_at IS NULL`), for Uniqueness; drizzle-kit generates it.
- **Units in the database:** no CHECK on `unit`, as on the vehicles' `category`, so a unit added later needs no rebuild of the table. The server accepts only codes of the list.
- **Currency:** prices are in the workshop's currency (`workshops.currency`). Whether a workshop needs several currencies is still open (spec §19, question 2); a currency of its own for a service would be an added column.

## Rules

- **Required:** the name, the price and the unit. The form starts with the unit `service`.
- **What an edit can change:** `name`, `category`, `description`, `price` and `unit`.
  - `null` or a blank string clears `category` (its key becomes `''`) and `description`.
  - `name`, `price` and `unit` can't be cleared. A name that `singleLine` leaves blank answers 400 `VALIDATION_FAILED`.
- **The price:**
  - An amount in the workshop's currency, in minor units, never negative.
  - It is the base price: a work order line copies it and may change it, and a discount belongs to the line.
  - 0 means the price is agreed for each order and entered on its line.
- **Units:**

  | Code | Shown | For |
  |---|---|---|
  | `service` | «усл.» | a job as a whole, such as a diagnosis |
  | `hour` | «ч» | an hour of work. A line's quantity may be 1.5, since quantities are thousandths |
  | `piece` | «шт.» | each item: a wheel, a spark plug fitted |
  | `set` | «компл.» | each set, such as the brake pads of one axle |

  - An unknown code answers 400 `VALIDATION_FAILED`.
  - Responses give `unit` as a plain string. A client shows a code it doesn't know as «ед.».
- **Categories:**
  - Free text, so that each workshop names its own. The form suggests the categories already in use.
  - All services with one `category_key`, active or archived, share one spelling. Two rules keep it so:
    - **A new key:** when a save gives a service a key it didn't have (a create, or a move to another category), and another service has that key, the category takes that service's spelling. So «то» joins «ТО», even one of the archive.
    - **The same key:** when a save keeps the service's key, the spelling sent is kept only if no other service has that key. Otherwise the stored spelling stays, and for the category the edit changes nothing. So the only service in «то» can be respelled «ТО», but one of two can't. Respelling a category that several services share waits for renaming a category (Later).
  - A category in Latin letters that looks like a Cyrillic one, such as «TO» for «ТО», is another key, and so another category.
- **Uniqueness:**
  - Two active services can't have the same name in the same category: the same `name_key` and `category_key`.
  - Creating one, renaming or moving one into such a clash, or restoring one into it, answers 409 `SERVICE_NAME_TAKEN` and saves nothing.
  - The same name in two categories is allowed, such as «Замена масла» under «Скутеры» and under «Мотоциклы».
  - An archived service never clashes, so a name can be used again once its service is archived.
- **Search:** each word of one query string, folded as `name_key` is, is found in `name_key` or in `category_key`, not necessarily the same one for every word. So «замена масл» finds «Замена масла», «двигатель» finds each service in «Двигатель», and «замена то» finds «Замена масла» in «ТО».
- **The list:**
  - Optionally one category: the `category` sent, folded, equals `category_key`. A blank `category` answers 400 `VALIDATION_FAILED`: services without a category show with no filter.
  - In name order (`name_key`, then `id`), and paged as the clients' list is: `{ items, nextCursor }`, with the cursor bound to the folded query, the folded category and the archive filter.
- **The categories:** each non-empty `category_key` of the active services once, with its spelling, in key order.
- **Archiving:**
  - An archived service drops out of the default list, search, the categories and the work order's picker.
  - Work order lines made from it keep what they copied.
  - It can't be edited: 422 `SERVICE_ARCHIVED`. It must be restored first.
  - Archiving one already archived, or restoring one already active, answers with the service as it is, whatever its version, as for clients.
- **A change to a service:** an edit changes the price and the unit of the lines made from then on. Lines already in work orders keep what they copied (spec §9.5), and so do approved estimates.
- **Concurrency:** an edit, an archive and a restore each carry the `version` the service read. A mismatch answers 409 `CONFLICT` and overwrites nothing.
- **An edit that changes nothing**, as the server would store each field it sends, answers with the service as it is: no new `version` and no audit entry, as for clients. Its `version` must still match.
  - The name is stored as `singleLine` leaves it. Spaces around it, and characters that show as nothing, change nothing; another case, or other spacing inside it, is a change.
  - A category respelled while another service has its key changes nothing (Categories).
- **Retries:**
  - Creating takes an `Idempotency-Key`, through `postOnce`. The uniqueness check runs inside it, after the lookup of the stored result. A 409 rolls back and is never stored, so the same key works once the clash is gone.
  - `operations` keeps only the new service's id.
  - The web form keeps one key for exactly the fields it was made for, as the clients form does.
- **Audit:**
  - Creating, editing, archiving and restoring each write an `audit_log` entry in the same transaction, with the author and the time.
  - A price list holds no personal data, so every field is recorded with its values, the category as stored. A price change shows the old price and the new one (CLAUDE.md: a change to an amount records an author and a time).
- **Not a finance field:** the base price is seen by everyone who fills in work orders. A cost of labor, such as a mechanic's rate, would be one, if it is ever added.

## Permissions

New catalog codes in `packages/domain/src/permissions.ts`:

| Code | Lets the user |
|---|---|
| `services.read` | see the price list, and pick a service for a work order line |
| `services.create` | add a service |
| `services.edit` | edit a service, its price included |
| `services.archive` | archive and restore a service |

| Preset | Codes |
|---|---|
| Owner | all |
| Receptionist | `services.read`. Prices are the owner's to set; the owner may grant more to a receptionist's permission set. Whether a work order may have a labor line with no service, for a job the price list lacks, is for the work orders spec |
| Mechanic | `services.read`, for labor lines |
| Seller/storekeeper | none in R1 |
| Finance | `services.read`, for reports by service later |

## API

| Route | Requires | Does |
|---|---|---|
| `GET /api/v1/services` | `services.read` | The list. Query parameters: `query`, `category`, `archived` (`false` by default; `true` lists the archive alone), `limit` (50 by default, at most 200) and `cursor` |
| `GET /api/v1/services/categories` | `services.read` | The categories of the active services: `{ categories: [string] }` |
| `POST /api/v1/services` | `services.create` | Creates a service. Requires an `Idempotency-Key`. 409 `SERVICE_NAME_TAKEN`; 422 `IDEMPOTENCY_KEY_REUSED` |
| `GET /api/v1/services/{serviceId}` | `services.read` | The service |
| `PATCH /api/v1/services/{serviceId}` | `services.edit` | Changes the fields sent, with `version`. 409 `SERVICE_NAME_TAKEN`; 422 `SERVICE_ARCHIVED` |
| `POST /api/v1/services/{serviceId}/archive` | `services.archive` | Archives, with `version` |
| `POST /api/v1/services/{serviceId}/restore` | `services.archive` | Restores, with `version`. 409 `SERVICE_NAME_TAKEN` when an active service took its name meanwhile |

- **Money:** `price` is the API's first amount, and it sets the pattern: a whole number of minor units, in requests and responses alike.
- **The currency:** the session's `workshop` gains `currency`, the workshop's ISO 4217 code such as RUB, so that clients format prices. It is optional, as the `workshop` object itself is: an older server sends none, and a client then assumes RUB, the default.
- **Errors:** an unknown id, or a service of another workshop, is 404 `NOT_FOUND`. New error codes: `SERVICE_NAME_TAKEN` and `SERVICE_ARCHIVED`.

## Web

- **Where:** «Настройки» → «Прайс-лист», an entry with the hint «Услуги мастерской и их цены», for a user with `services.read`. The spec's menu (§4) has no section of its own for it.
- **The list:**
  - the search field «Поиск по названию или категории»;
  - the category filter, «Все категории» and the categories in use;
  - the switch «Архив»;
  - the button «Новая услуга», with `services.create`.
  - Rows show the name, the category, and the price with its unit, such as «1 500,00 ₽ / ч». A price of 0 shows «цена в заказе». At 360 px the rows become cards.
  - The search, the category and the archive switch stay in the address, so that Back from a service's page brings them back.
  - While the list asks the server for its rows, for another search, after a change or on coming back to the window, the rows shown stay, dimmed, and they, or the text that there are none, are marked busy for screen readers.
  - If reading them again fails, they stay, no longer dimmed, under «Не удалось загрузить прайс-лист заново. Возможно, он устарел.» with «Повторить», which says «Загрузка…» while it reads them again; a screen reader hears each failure anew. Below the rows, the same words and «Повторить» take the place of «Показать ещё» until the rows are read again. A retry that goes through takes the focus from the notice, which goes, to the list.
  - «Показать ещё» and «Повторить» wait, while the rows are read, without being disabled, so that a keyboard on them keeps its place.
- **The service page**, which a row opens:
  - with `services.edit`, the form; without it, the same fields, read-only;
  - «В архив», with `services.archive`, whether or not the user may edit.
  - An archived service says «Услуга в архиве» and offers only «Вернуть из архива».
  - It reads the service each time it opens, and shows it only as that read found it, never as an earlier visit read it: a read that fails says «Не удалось загрузить услугу.», with «Повторить». Once the page shows it, nothing reads it again by itself, so that nothing moves under the form.
- **The form, for creating and editing:**
  - «Название»;
  - «Категория», with the categories in use suggested, and the hint «Например: ТО, Двигатель, Шиномонтаж»;
  - «Цена», in the workshop's currency: «1500», «1 500,50» or «1500.5» (`parseMoney`), with the hint «0 — цену укажут в заказ-наряде»;
  - «Единица»: «Услуга», «Час», «Штука» or «Комплект»;
  - «Описание»;
  - «Сохранить» and «Отмена».
  - It works at 360 px, in one column.
  - Saving with errors moves the focus to the first field that has one, «Название» too when the server finds the name taken.
  - A new service, once saved, opens its page in place of the form, so that Back leads to the list. A saved edit stays on the page, which says «Изменения сохранены.» until something is typed again. «Отмена» goes back to the list.
  - A unit whose code the client doesn't know shows as «ед.», and stays as it is unless the user picks another.
- **Archiving asks first:** «Перенести услугу в архив? Её нельзя будет выбрать в заказ-наряде, а прежние заказы не изменятся.»
- **Errors:**
  - A price that isn't one, under «Цена»: «Цена — это рубли и копейки, например 1 500,50.»; a negative one: «Цена не может быть меньше нуля.»; one above the maximum: «Цена не может быть больше 99 999 999,99 ₽.», the maximum in the workshop's currency.
  - A name taken, under «Название»: «Такая услуга уже есть в этой категории.»
  - A restore into a clash: «Не удалось вернуть из архива: в этой категории уже есть действующая услуга с таким названием. Переименуйте её или перенесите в архив.»
  - A network error, or a save that has no answer within 30 s (architecture §12), keeps what was typed, and says it can't tell whether the change was saved, with the clients' words: «Нет связи с сервером: неизвестно, сохранилось ли. Нажмите «Сохранить» ещё раз, ничего не меняя, — копии не будет.» Sent again unchanged, the input is a retry (Rules → Retries), so nothing is saved twice (spec §15 case 11).
  - A conflict: «Услугу уже изменили. Загрузите её заново и повторите правку.», with the button «Загрузить заново».
  - An archived service: «Услуга в архиве. Верните её из архива, чтобы изменить.», with «Загрузить заново», which shows it archived, with «Вернуть из архива».
  - A save that changes nothing still asks the server, sending the `version` alone (Rules → An edit that changes nothing). If the service changed meanwhile, even by the user's own save whose answer was lost, it gets the conflict; if it was archived meanwhile, «Услуга в архиве. Верните её из архива, чтобы изменить.» The form says «Изменения сохранены.» only once the server confirms (spec §15 case 11).
- **Scanning:** the service page is a form, so a scan there offers what it found rather than leave the page and what was typed.
- **The picker for work order lines** belongs to work orders. It searches `GET /api/v1/services` and shows each service's name, category and price.

## App

None in R1: the app shows a work order's lines with what they copied. If work orders let a mechanic add labor lines on the phone, the app then reads `GET /api/v1/services`, with `services.read`.

## Acceptance criteria

1. **Create:** Given a user with `services.create`, when they create «Замена масла» in «ТО» at «1 500,00 ₽» per service, then it is in the list with its price and unit, and `audit_log` has an entry with them as the author and the price.
2. **Search:** Given «Замена масла» in «ТО» and «Замена цепи» in «Двигатель», when someone searches «замена масл», then only the first is found. «двигатель» finds only the second, and «замена то» only the first.
3. **The category filter:** Given the same two services, when the list is asked for the category «двигатель», then only «Замена цепи» is in it. A blank `category` answers 400 `VALIDATION_FAILED`.
4. **Categories:**
   - Given active services in «ТО» and «Двигатель», and an archived one in «Тюнинг», then the categories are «Двигатель» and «ТО», once each.
   - A service saved with the category «то» is stored as «ТО». One saved with «тюнинг», while only the archived service has that key, is stored as «Тюнинг».
   - The only service in «шиномонтаж» can be respelled «Шиномонтаж». With two services in «шиномонтаж», respelling one keeps «шиномонтаж», and the edit changes nothing.
5. **Uniqueness:**
   - Given an active «Замена масла» in «ТО», when «замена  масла» is created in «ТО», then the server answers 409 `SERVICE_NAME_TAKEN` and saves nothing. Once the first is renamed, the same request with the same `Idempotency-Key` saves it.
   - When it is created in «Скутеры», then it is saved. Moving it to «ТО» by an edit answers 409 `SERVICE_NAME_TAKEN`.
   - Once the first is archived, a new «Замена масла» in «ТО» is saved, and restoring the archived one answers 409 `SERVICE_NAME_TAKEN`.
6. **The price and unit:**
   - 0 is accepted.
   - A negative price, a price that isn't a whole number of kopecks, or one above «99 999 999,99 ₽» answers 400 `VALIDATION_FAILED`.
   - So does an unknown `unit`.
7. **A price change:**
   - Given a service at «1 500,00 ₽», when its price is changed to «1 800,00 ₽», then its `version` goes up, and the audit entry holds both prices.
   - Once work orders exist, a line made from it before keeps «1 500,00 ₽» (spec §9.5).
8. **An edit that changes nothing:** Given a service in «ТО», and another service in «ТО», when an edit sends its name with spaces around it and a zero-width space in it, its category as «то», and its price and unit as they are, then the answer is the service as it was, with the same `version` and no audit entry. Its name in another case, or with two spaces between its words, gets a new `version` and an audit entry.
9. **Archive:**
   - Given an archived service, then the default list, search and the categories leave it out, and the archive shows it.
   - Editing it answers 422 `SERVICE_ARCHIVED`, and restoring it brings it back.
   - An archive retried with the old version answers with the archived service, not a conflict.
10. **Conflict:** Given two users who opened the same service at version 3, when the first saves and then the second saves, then the second gets 409 `CONFLICT`, and the first's change stays.
11. **A retried create:** Given a create that timed out on the client's side, when it is sent again with the same `Idempotency-Key`, then one service exists, and `operations` holds its id.
12. **Paging:** Given 120 services, when the list is read 50 at a time, then three pages hold each service once, in name order. A cursor sent with another query or category gets 400 `BAD_REQUEST`.
13. **Permissions:** Given a user without `services.read`, when they ask for the list, the categories or a service, then they get 403 `FORBIDDEN`. Without `services.edit`, an edit gets 403. The permission matrix covers every route.
14. **The currency:** Given a workshop whose currency is RUB, then the session's `workshop.currency` is RUB.
15. **Network error:** Given the server is unreachable when the form is saved, then the form keeps its input, never says it saved, and says it can't tell whether the change was saved (spec §15 case 11).
16. **Another workshop:** Given a service of another workshop in the database, when a route names it in its path, then the answer is 404 `NOT_FOUND`, and it is never in a list or among the categories (spec §15 case 2).
17. **A save without changes:** Given a service changed or archived since its page read it, even by the user's own save whose answer was lost, when the form is saved with nothing changed, then it sends the `version` alone, and shows the conflict or that the service is archived, never «Изменения сохранены.» (spec §15 case 11).

## Later

- Standard labor hours and actual time (spec §9.5, P2).
- Templates of works by vehicle category or model (spec §9.6, P1), with maintenance.
- Prices by vehicle category or engine size, if the owner wants them.
- Renaming a category for all its services at once.
- Importing a price list from a spreadsheet.
- Grouping the list by category.
