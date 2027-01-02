# Services (price list)

The feature spec for spec §9.5 ([spec/modules/price-list.md](../spec/modules/price-list.md)) in release R1. Agent-workflow §3 says what a feature spec covers; the owner may revise any choice here, and the PR that changes one updates this file.

## Scope

Spec §9.5 gives no requirement IDs. The price list serves WO-006, labor lines with a quantity and a price (P0), in [work orders](work-orders.md).

| Requirement (spec §9.5) | Priority | In R1 |
|---|---|---|
| The catalog of services: name, category, description, base price, unit of measure and an active flag | P0, for WO-006 | Yes |
| The name and price copied into a work order line as a snapshot | P0 | Yes, by work orders. This module keeps the price list; a price change never touches a line already made |
| Standard labor hours and actual time | P2 | Later |

## Data

A new table, `services`. Nothing is deleted: archiving takes a service out of use, and work orders keep their copies of it.

| Column | Type | Notes |
|---|---|---|
| `id` | TEXT | `newId()` |
| `workshop_id` | TEXT | FK to `workshops`. `UNIQUE (workshop_id, id)`, for the composite foreign keys of the tables that name a service, such as work order lines |
| `name` | TEXT, not null | one line (`singleLine`), 1–200 characters |
| `name_key` | TEXT, not null | `name` for search, uniqueness and order, folded as `nameKey` folds a client's name |
| `category` | TEXT | free text, such as «ТО», «Двигатель» or «Шиномонтаж»: one line, up to 100 characters; null when none |
| `category_key` | TEXT, not null | `category` folded as `name_key` is, and `''` when there is none, so that uniqueness and the filter need no NULL handling |
| `description` | TEXT | up to 2,000 characters |
| `price` | INTEGER, not null | the base price in minor units (kopecks): 0 to 9,999,999,999, that is 99 999 999,99 ₽ (CHECK `price >= 0`) |
| `unit` | TEXT, not null | a code from the list of units (see Rules): `service`, `hour`, `piece` or `set` |
| `archived_at` | INTEGER | when it was archived; null while active |
| `version` | INTEGER | optimistic concurrency |
| `created_at`, `updated_at` | INTEGER | server time, epoch milliseconds |

- **Indexes:** `(workshop_id, name_key, id)` for the list. A unique index on `(workshop_id, category_key, name_key)` over the active services alone (`WHERE archived_at IS NULL`), for Uniqueness.
- **Units in the database:** no CHECK on `unit`, as on the vehicles' `category`, so a unit added later needs no rebuild of the table. The server accepts only codes of the list.

## Rules

- **Required:** the name, the price and the unit. The form starts with the unit `service`.
- **The price:**
  - An amount in the workshop's currency, in minor units, never negative.
  - It is the base price: a work order line copies it and may change it, and a discount belongs to the line ([work orders](work-orders.md)).
  - 0 means the price is agreed for each order and entered on its line.
- **Units:**

  | Code | Shown | For |
  |---|---|---|
  | `service` | «усл.» | a job as a whole, such as a diagnosis |
  | `hour` | «ч» | an hour of work. A line's quantity may be 1,5, since quantities are thousandths |
  | `piece` | «шт.» | each item: a wheel, a spark plug fitted |
  | `set` | «компл.» | each set, such as the brake pads of one axle |

  - Responses give `unit` as a plain string. A client shows a code it doesn't know as «ед.».
- **Categories:**
  - Free text, so that each workshop names its own. The form suggests the categories already in use.
  - On save, a category that differs from one in use only in case or spacing takes the spelling in use, that of the service with its `category_key` updated last. So «то» joins «ТО», and the list never shows both.
- **Uniqueness:**
  - Two active services can't have the same name in the same category: the same `name_key` and `category_key`.
  - Creating one, renaming or moving one into such a clash, or restoring one into it, answers 409 `SERVICE_NAME_TAKEN` and saves nothing.
  - The same name in two categories is allowed, such as «Замена масла» under «Скутеры» and under «Мотоциклы».
  - An archived service never clashes, so a name can be used again once its service is archived.
- **Search:** every word of one query string, folded as `name_key` is, is found in the name or the category. So «замена масл» finds «Замена масла», and «двигатель» finds each service in «Двигатель».
- **The list:**
  - Optionally one category: the `category` sent, folded, equals `category_key`.
  - In name order (`name_key`, then `id`), and paged as the clients' list is: `{ items, nextCursor }`, with the cursor bound to the query, the category and the archive filter.
- **Archiving:**
  - An archived service drops out of the default list, search, the categories and the work order's picker.
  - Work order lines made from it keep what they copied.
  - It can't be edited: 422 `SERVICE_ARCHIVED`. It must be restored first.
  - Archiving one already archived, or restoring one already active, answers with the service as it is, whatever its version, as for clients.
- **A price change:** an edit changes the price of the lines made from then on. Lines already in work orders keep the price they copied (spec §9.5), and so do approved estimates.
- **Concurrency:** an edit, an archive and a restore each carry the `version` the service read. A mismatch answers 409 `CONFLICT` and overwrites nothing.
- **An edit that changes nothing** answers with the service as it is, with no new `version` and no audit entry, as for clients. Its `version` must still match.
- **Retries:**
  - Creating takes an `Idempotency-Key`, through `postOnce`. The uniqueness check runs inside it, after the lookup of the stored result, and a 409 is never stored.
  - `operations` keeps only the new service's id.
  - The web form keeps one key for exactly the fields it was made for, as the clients form does.
- **Audit:**
  - Creating, editing, archiving and restoring each write an `audit_log` entry in the same transaction, with the author and the time.
  - A price list holds no personal data, so every field is recorded with its values. A price change shows the old price and the new one (CLAUDE.md: a change to an amount records an author and a time).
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
| Receptionist | `services.read`. Prices are the owner's to set; the owner may grant more to a receptionist's permission set |
| Mechanic | `services.read`, for labor lines |
| Seller/storekeeper | none in R1 |
| Finance | `services.read`, for reports by service later |

## API

| Route | Requires | Does |
|---|---|---|
| `GET /api/v1/services` | `services.read` | The list. Query parameters: `query`, `category`, `archived` (`false` by default; `true` lists the archive alone), `limit` (50 by default, at most 200) and `cursor` |
| `GET /api/v1/services/categories` | `services.read` | The categories of the active services, in order: `{ categories: [string] }` |
| `POST /api/v1/services` | `services.create` | Creates a service. Requires an `Idempotency-Key`; 409 `SERVICE_NAME_TAKEN` |
| `GET /api/v1/services/{serviceId}` | `services.read` | The service |
| `PATCH /api/v1/services/{serviceId}` | `services.edit` | Changes the fields sent, with `version`. 409 `SERVICE_NAME_TAKEN`; 422 `SERVICE_ARCHIVED` |
| `POST /api/v1/services/{serviceId}/archive` | `services.archive` | Archives, with `version` |
| `POST /api/v1/services/{serviceId}/restore` | `services.archive` | Restores, with `version`. 409 `SERVICE_NAME_TAKEN` when an active service took its name meanwhile |

- **Money:** `price` is a whole number of minor units in requests and responses, as every amount in the API is.
- **The currency:** the session's `workshop` gains `currency`, the workshop's ISO 4217 code such as RUB, so that clients format prices. It is optional, as `timezone` is: an older server sends none, and a client then assumes RUB, the default.
- **Errors:** an unknown id, or a service of another workshop, is 404 `NOT_FOUND`. New error codes: `SERVICE_NAME_TAKEN` and `SERVICE_ARCHIVED`.

## Web

- **Where:** «Настройки» → «Прайс-лист», a tile with the hint «Услуги мастерской и их цены», for a user with `services.read`. The spec's menu (§4) has no section of its own for it.
- **The list:**
  - the search field «Поиск по названию или категории»;
  - the category filter, «Все категории» and the categories in use;
  - the switch «Архив»;
  - the button «Новая услуга», with `services.create`.
  - Rows show the name, the category, and the price with its unit, such as «1 500,00 ₽ / ч». A price of 0 shows «цена в заказе». At 360 px the rows become cards.
- **The service page**, which a row opens:
  - with `services.edit`, the form, and «В архив» with `services.archive`;
  - without it, the same fields, read-only.
  - An archived service says «Услуга в архиве» and offers only «Вернуть из архива».
- **The form, for creating and editing:**
  - «Название»;
  - «Категория», with the categories in use suggested, and the hint «Например: ТО, Двигатель, Шиномонтаж»;
  - «Цена», in the workshop's currency: «1500», «1 500,50» or «1500.5» (`parseMoney`), with the hint «0 — цену укажут в заказ-наряде»;
  - «Единица»: «Услуга», «Час», «Штука» or «Комплект»;
  - «Описание»;
  - «Сохранить» and «Отмена».
  - It works at 360 px, in one column.
- **Archiving asks first:** «Перенести услугу в архив? Её нельзя будет выбрать в заказ-наряде, а прежние заказы не изменятся.»
- **Errors:**
  - A name taken, under «Название»: «Такая услуга уже есть в этой категории.»
  - A network error keeps what was typed: «Не удалось сохранить: нет связи с сервером. Попробуйте снова.» (spec §15 case 11).
  - A conflict: «Услугу уже изменили. Загрузите её заново и повторите правку.», with the button «Загрузить заново».
  - An archived service: «Услуга в архиве. Верните её из архива, чтобы изменить.»
- **The picker for work order lines** belongs to [work orders](work-orders.md). It searches `GET /api/v1/services` and shows each service's name, category and price.

## App

None in R1: the app shows a work order's lines with what they copied. If work orders let a mechanic add labor lines on the phone, the app then reads `GET /api/v1/services`, with `services.read`.

## Acceptance criteria

1. **Create:** Given a user with `services.create`, when they create «Замена масла» in «ТО» at 1 500,00 ₽ per service, then it is in the list with its price and unit, and `audit_log` has an entry with them as the author and the price.
2. **Search:** Given «Замена масла» in «ТО» and «Замена цепи» in «Двигатель», when someone searches «замена масл», then only the first is found; «двигатель» finds only the second.
3. **Categories:** Given active services in «ТО» and «Двигатель», and an archived one in «Тюнинг», then the categories are «Двигатель» and «ТО», once each. A service saved with the category «то» is stored as «ТО».
4. **Uniqueness:**
   - Given an active «Замена масла» in «ТО», when «замена  масла» is created in «ТО», then the server answers 409 `SERVICE_NAME_TAKEN` and saves nothing.
   - When it is created in «Скутеры», then it is saved.
   - Once the first is archived, a new «Замена масла» in «ТО» is saved, and restoring the archived one answers 409 `SERVICE_NAME_TAKEN`.
5. **The price:** 0 is accepted. A negative price, a price that isn't a whole number of kopecks, or one above 99 999 999,99 ₽ answers 400 `VALIDATION_FAILED`.
6. **A price change:**
   - Given a service at 1 500,00 ₽, when its price is changed to 1 800,00 ₽, then its `version` goes up, and the audit entry holds both prices.
   - Once work orders exist, a line made from it before keeps 1 500,00 ₽ (spec §9.5).
7. **Archive:**
   - Given an archived service, then the default list, search and the categories leave it out, and the archive shows it.
   - Editing it answers 422 `SERVICE_ARCHIVED`, and restoring it brings it back.
   - An archive retried with the old version answers with the archived service, not a conflict.
8. **Conflict:** Given two users who opened the same service at version 3, when the first saves and then the second saves, then the second gets 409 `CONFLICT`, and the first's change stays.
9. **A retried create:** Given a create that timed out on the client's side, when it is sent again with the same `Idempotency-Key`, then one service exists, and `operations` holds its id.
10. **Paging:** Given 120 services, when the list is read 50 at a time, then three pages hold each service once, in name order. A cursor sent with another query or category gets 400 `BAD_REQUEST`.
11. **Permissions:** Given a user without `services.read`, when they ask for the list, the categories or a service, then they get 403 `FORBIDDEN`. Without `services.edit`, an edit gets 403. The permission matrix covers every route.
12. **Network error:** Given the server is unreachable when the form is saved, then the form keeps its input and says nothing was saved (spec §15 case 11).
13. **Another workshop:** Given a service of another workshop in the database, when a route names it in its path, then the answer is 404 `NOT_FOUND`, and it is never in a list or among the categories (spec §15 case 2).

## Later

- Standard labor hours and actual time (spec §9.5, P2).
- Templates of works by vehicle category or model (spec §9.6, P1), with maintenance.
- Prices by vehicle category or engine size, if the owner wants them.
- Renaming a category for all its services at once.
- Importing a price list from a spreadsheet.
- Grouping the list by category.
