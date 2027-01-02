# Work orders

The feature spec for spec §9.4 ([spec/modules/work-orders.md](../spec/modules/work-orders.md)) in release R1, with what work orders carry of §9.5 price list, §9.6 maintenance and §9.7 tuning and tire service. Agent-workflow §3 says what a feature spec covers; the owner may revise any choice here, and the PR that changes one updates this file.

Where the spec leaves a choice open, the rule here is the owner's decision, marked "(decision N)": on 2027-01-02 the owner took every recommended default. [Decisions for the owner](#decisions-for-the-owner) lists them with their options.

Work orders build on [clients](clients.md), [vehicles](vehicles.md), the price list ([services](services.md)) and [users](users.md), who are assigned to orders. Payments, the next module, and photos and documents (spec §9.14) come later in R1; this file says where they connect.

## Scope

| ID | Requirement | Priority | In R1 |
|---|---|---|---|
| WO-001 | A number unique within the workshop | P0 | Yes |
| WO-002 | Link to the client and the client's vehicle | P0 | Yes |
| WO-003 | Server-side check of the client/vehicle link | P0 | Yes, in `create_work_order` and when a draft is accepted |
| WO-004 | Type, status, intake date and planned due date | P0 | Yes |
| WO-005 | Complaint, diagnostics and result | P0 | Yes, as text |
| WO-006 | Labor lines with quantity and price | P0 | Yes: labor lines, and material lines without stock (decision 4) |
| WO-007 | Responsible person and performers | P0 | Yes, once users can be created ([users](users.md)) |
| WO-008 | History of statuses and changes | P0 | Yes: the status history, and a change log from `audit_log` |
| WO-009 | Estimate versioning and recording of the approval | P1 | Yes: `approve_estimate` is a spec §11 operation, and CLAUDE.md keeps the approved estimate apart from the actual total |
| WO-010 | Actual total separate from the estimate | P0 | Yes |
| WO-011 | Intake photos and attachments | P1 | With photos and documents (spec §9.14), later in R1 |
| WO-012 | Work order PDF/printing | P1 | Yes: print views, and «Сохранить как PDF» (architecture §17) |
| WO-013 | Quality check before handover | P1 | Yes: a required step before `ready` (decision 6) |
| WO-014 | Service history after closing | P0 | Yes, on the vehicle's and the client's cards (VEH-007, CLI-004) |

Also in R1: price-list lines with snapshots, quantity, price, discount and comment (spec §9.5); the maintenance history built from closed work orders (§9.6, P0); tuning and tire service as basic types (§9.7, P0). Their specialized fields are P1, under Later.

**Prerequisites:**
- **Users (AUTH-002, AUTH-003):** today only the first-run `admin` exists, so nobody else can be assigned, and no mechanic can sign in. User management, specified in [users](users.md), ships first. Its `activeUsersHolding(db, workshopId, 'work_orders.read')`, which counts implied codes, lists the assignees and checks them (`ASSIGNEE_NOT_ALLOWED`). Until then the server's tests make users with factories.
- **The price list:** the services server (#128, merged in #136) and its web screens (#129, PR #138).
- **The app's upload queue** (see App), before the mobile workspace.

## Data

Every table is STRICT, with `workshop_id` and composite foreign keys on `(workshop_id, …)`, as in [clients](clients.md). Times are server epoch milliseconds. Money is INTEGER kopecks, quantities INTEGER thousandths, discounts INTEGER basis points.

### `work_orders`

R1 never deletes a work order. A draft no longer wanted is cancelled, so numbers leave no gaps.

| Column | Type | Notes |
|---|---|---|
| `id` | TEXT | `newId()` |
| `workshop_id` | TEXT | FK to `workshops`. `UNIQUE (workshop_id, id)` |
| `number` | INTEGER, not null | from `document_counters`. `UNIQUE (workshop_id, number)` (WO-001) |
| `type` | TEXT, not null | a code of `WORK_ORDER_TYPES` in `packages/domain`: `repair`, `maintenance`, `tuning`, `tire_service`, `diagnostics` or `other`. No CHECK, as for vehicle categories: a type added later rebuilds no table |
| `status` | TEXT, not null | one of the eleven statuses (CHECK) |
| `held_from` | TEXT | the status an order on hold returns to. CHECK: set exactly while `status` is `on_hold`, and then `accepted`, a work stage, `quality_check` or `ready` |
| `client_id` | TEXT, not null | FK `(workshop_id, client_id)` to `clients`. Fixed at creation (see Rules) |
| `vehicle_id` | TEXT, not null | FK `(workshop_id, vehicle_id)` to `vehicles`. Fixed at creation |
| `complaint` | TEXT | the complaint, or the task; at most 2,000 characters |
| `condition` | TEXT | the condition at intake: damage, remarks, what was left with the vehicle; at most 2,000. Fixed once the order is accepted (decision 14) |
| `diagnostics` | TEXT | the findings; at most 4,000 |
| `result` | TEXT | what was done, and the outcome; at most 4,000 |
| `recommendations` | TEXT | recommendations and the next service (spec §3.2), such as work the client declined; at most 2,000 |
| `due_on` | TEXT | the planned due date, `YYYY-MM-DD` (CHECK on the pattern) |
| `total` | INTEGER, not null | the actual total (WO-010): the sum of the priced lines' amounts, which the server keeps up to date; frozen at closing. CHECK `total >= 0` |
| `currency` | TEXT, not null | the workshop's currency at creation (architecture §9) |
| `accepted_at` | INTEGER | the intake: when the order first became `accepted`. Null while a `draft`; set in every other status but `cancelled`, where it stays as it was (CHECK) |
| `closed_at` | INTEGER | the closing, which is the handover. Set exactly while `closed` (CHECK) |
| `cancelled_at` | INTEGER | set exactly while `cancelled` (CHECK) |
| `created_by` | TEXT, not null | FK to `users` |
| `version` | INTEGER | optimistic concurrency: every change to the order, its lines or its assignments raises it |
| `created_at`, `updated_at` | INTEGER | |

Indexes: `(workshop_id, status, number)`, `(workshop_id, client_id, number)` and `(workshop_id, vehicle_id, number)`.

### `work_order_items`

Labor and material lines (spec §9.5). A line of an open order can be changed and removed. Lines are listed in the order they were added, labor first.

| Column | Type | Notes |
|---|---|---|
| `id`, `workshop_id` | TEXT | as above |
| `work_order_id` | TEXT, not null | FK to `work_orders` |
| `kind` | TEXT, not null | `labor`, or `material`: a part, material or consumable (CHECK; decision 4) |
| `service_id` | TEXT | the price-list service a labor line came from: FK to `services`. Null for a free-text line, and for every material line (CHECK) |
| `name` | TEXT, not null | the service's name as it was (the snapshot), or the name typed; 1–200 characters |
| `unit` | TEXT, not null | a code of `ITEM_UNITS`: every unit of the services (`service`, `hour`, `piece`, `set`) and `liter`. No CHECK; a client shows a code it doesn't know as «ед.», as for services |
| `quantity` | INTEGER, not null | thousandths, so 1.5 h is 1500: from 1 to 1,000,000, that is up to 1,000 units (CHECK) |
| `price` | INTEGER | kopecks per unit, from 0 to 9,999,999,999 («99 999 999,99 ₽», the services' `SERVICE_PRICE_MAX`; CHECK, on which the safe integers below rest). Null while the line has no price (decision 3) |
| `discount_bp` | INTEGER, not null | the discount in basis points, 0 to 10,000 (7.5% is 750); 0 by default (CHECK) |
| `amount` | INTEGER | the line's amount, which the server computes (see Rules). Null exactly while `price` is (CHECK) |
| `comment` | TEXT | at most 1,000 characters |
| `performer_id` | TEXT | who did the work: FK to `users`. Labor lines only (CHECK) |
| `created_at`, `updated_at` | INTEGER | |

Index: `(workshop_id, work_order_id)`.

**Safe integers:** a line's amount is at most 9,999,999,999 × 1,000 = 9,999,999,999,000 kopecks, about 10^13. So 300 lines, the most an order holds, total at most about 3.0 × 10^15, under 2^53 ≈ 9.007 × 10^15. Totals and sums thus stay exact as `Money`, in JavaScript and as Kotlin's `Long`. Only the product inside one line's computation, price × quantity × (10,000 − discount), reaches about 10^20, so it is computed in BigInt.

### `work_order_assignments`

| Column | Type | Notes |
|---|---|---|
| `workshop_id` | TEXT | |
| `work_order_id` | TEXT, not null | FK to `work_orders` |
| `user_id` | TEXT, not null | FK to `users` |
| `type` | TEXT, not null | `responsible` or `performer` (CHECK): the spec's assignment type |
| `assigned_by` | TEXT, not null | FK to `users` |
| `assigned_at` | INTEGER, not null | |

The primary key is `(work_order_id, user_id, type)`; a partial unique index allows one `responsible` per order, and `(workshop_id, user_id)` serves «Мои заказы». Removing an assignment deletes its row; the audit log keeps who made the change, and when.

### `work_order_status_history`

Append-only: triggers refuse UPDATE and DELETE.

| Column | Type | Notes |
|---|---|---|
| `id`, `workshop_id` | TEXT | |
| `work_order_id` | TEXT, not null | FK to `work_orders` |
| `old_status` | TEXT | null for the status the order was created with |
| `new_status` | TEXT, not null | |
| `comment` | TEXT | the reason, required for `on_hold` and `cancelled` (CHECK: neither null nor empty for them); at most 500 characters |
| `author_id` | TEXT, not null | FK to `users` |
| `created_at` | INTEGER, not null | |

Index: `(workshop_id, work_order_id, created_at)`.

### `work_order_approvals`

The estimates the client decided on, one version each (WO-009). Append-only.

| Column | Type | Notes |
|---|---|---|
| `id`, `workshop_id` | TEXT | |
| `work_order_id` | TEXT, not null | FK to `work_orders` |
| `estimate_version` | INTEGER, not null | 1, 2, … per order: `UNIQUE (work_order_id, estimate_version)`. Not `version`, which elsewhere names a row's concurrency version |
| `amount` | INTEGER, not null | the estimate: the order's total when the decision was recorded |
| `items` | TEXT, not null | the lines as they were, as JSON (CHECK `json_valid`): each line's id, kind, name, unit, quantity, price, discount and amount |
| `decision` | TEXT, not null | `approved` or `declined` (CHECK) |
| `method` | TEXT, not null | `in_person`, `phone` or `messenger`. No CHECK, so a signature can join them (decision 10) |
| `comment` | TEXT | such as who agreed by phone; at most 500 characters |
| `recorded_by` | TEXT, not null | FK to `users` |
| `created_at` | INTEGER, not null | the date of the decision, as the server recorded it |

### Comments, counters, print details and triggers

- **`work_order_comments`,** append-only: `id`, `workshop_id`, `work_order_id` (FK), `author_id` (FK to `users`), `text` (1–2,000 characters) and `created_at`.
- **`document_counters`,** the per-workshop counters of document numbers (architecture §9): `workshop_id`, `document_type` (`work_order`; sales and storage contracts add their own) and `last_number`, with the primary key `(workshop_id, document_type)`.
- **`workshops.print_details`,** a new column: TEXT, at most 1,000 characters on at most 10 lines, null when none. The printed documents carry it under the workshop's name (decision 9). The server keeps it without the blank lines and spaces around it, and with each line break as `\n`: `\r\n` and a lone `\r` count, and compare, as the one character they print as.
- **Triggers,** in a custom migration:
  - `work_orders`: refuse DELETE, and refuse UPDATE of a row that is `closed` or `cancelled` (decision 7);
  - `work_order_items`, `work_order_assignments` and `work_order_approvals`: refuse INSERT, UPDATE and DELETE while the order is `closed` or `cancelled`;
  - `work_order_status_history`, `work_order_approvals` and `work_order_comments`: refuse UPDATE and DELETE.
  - Closing and cancelling write the order's row in one UPDATE, with `status`, `closed_at` or `cancelled_at`, `held_from`, `version` and `updated_at`: the trigger, which tests `OLD.status`, refuses any later one.
  - Comments, and photos later, never update the `work_orders` row, which the trigger refuses once the order is closed or cancelled.
  - A later migration that rebuilds a table drops its triggers, so a test lists the triggers expected after all migrations, and fails on a missing one.
  - Rebuilding `work_orders` must first drop the seven triggers on `work_order_items`, `work_order_assignments` and `work_order_approvals`, which read `work_orders`, and create them again after, or its `ALTER TABLE … RENAME` fails: since SQLite 3.26 that parses every trigger again, and they name the table the rebuild has just dropped.
  - A backfill of closed or cancelled orders, or of their lines, assignments or approvals, must drop the `*_when_final` triggers it hits and create them again after.
- **Readings:** `vehicle_readings.source_type` gains `work_order`, with the order's id as `source_id`, as [vehicles](vehicles.md) planned. The column has no CHECK, so only `READING_SOURCES` in `packages/domain` changes.

## Rules

### Numbers and types (WO-001, WO-004)

- **Numbers:** `create_work_order` takes the next number in the create's transaction, so a refused create takes none. The first create inserts the counter row, with 1, and each later one raises it. Numbers show as «№ 125» (decision 1), and are never reused: nothing is deleted, and a cancelled order keeps its number.
- **Types:** the six of spec §9.4, named «Ремонт», «ТО», «Тюнинг», «Шиномонтаж», «Диагностика» and «Прочая услуга». A client shows a type it doesn't know as «Прочая услуга».
- **The complaint's label** follows the type, on the form, the card and the print: «Жалоба» for repair and diagnostics, «Желаемый результат» for tuning (spec §3.6), «Что нужно сделать» for the rest. Otherwise in R1 a type labels the order, for filters, the history and the print views.
- **Specialized parts** are P1, under Later: tire service per wheel and axle with the tire size and type, tuning's configuration and installed components, maintenance templates and intervals (spec §9.6, §9.7). Until then a line's name or comment carries the wheel and the size: «Замена покрышки, заднее колесо, 160/60 R17».

### Intake: `create_work_order` (WO-002, WO-003)

- **Required:** the client, the vehicle and the type. Spec §19 Q15 leaves open which fields intake needs for each kind of vehicle (architecture O12). So, as for vehicles, the use case holds the rule, and requiring more later needs no migration.
- **Status:** a new order is `accepted` when the vehicle is here, which sets `accepted_at`, or a `draft` to finish later.
- **The client–vehicle check (WO-003, spec §15 case 3),** in the transaction that creates the order, and again when a draft is accepted:
  - an unknown client is 422 `CLIENT_NOT_FOUND`, and an archived one 422 `CLIENT_ARCHIVED`;
  - an unknown vehicle is 422 `VEHICLE_NOT_FOUND`, and an archived one 422 `VEHICLE_ARCHIVED`;
  - a vehicle whose current client is someone else is 422 `VEHICLE_NOT_OF_CLIENT`.
  - It holds at insert time, not through a foreign key: when the vehicle changes hands, its orders keep their client (architecture §9).
- **Client and vehicle are fixed:** a wrong one is fixed by cancelling the order, with a reason, and creating another.
  - A reading entered with the wrong vehicle stays in that vehicle's history, which is append-only.
  - If the next correct reading of that vehicle is lower, it needs `readings.lower` and a reason, such as «Ошибочно внесено с заказом № 125», as [vehicles](vehicles.md) says.
- **Readings at intake (spec §5 A):** the create of an `accepted` order may carry `readings: { mileage?: { value, reason? }, engineHours?: { value, reason? } }`.
  - They are dated today in the workshop's timezone, a mileage in the vehicle's unit, with the order as their source.
  - They follow [vehicles](vehicles.md): they need `readings.create`, and one out of order needs `readings.lower` and a reason.
  - A refusal, 403 `FORBIDDEN` or 422 `REASON_REQUIRED`, saves nothing: no order, no number, no reading.
  - A draft takes no readings, since the vehicle isn't there: a `draft` with readings answers 400 `VALIDATION_FAILED`. Once accepted, its card offers «Внести показание».
- **Also at creation:** the complaint, the condition, the due date, and the assignees, which need `work_orders.assign` too.

### Edits

- **What an edit changes:** the type, the complaint, the condition (see below), the diagnostics, the result, the recommendations and the due date of an open order.
- **Versions, as for clients:** an edit carries its `version`, which must match even for an edit that changes nothing. Such an edit answers with the order as it is, with no new version and no audit entry.
- **The condition at intake** is fixed once the order is `accepted` (decision 14). An edit that would change it then answers 400 `VALIDATION_FAILED` on the field, and a later remark is a comment. A draft's condition can still change. So the record of damage at intake, the workshop's protection in a dispute (spec §1.1), stays as the client saw it.
- **Closed and cancelled orders:** every change but comments answers 422 `WORK_ORDER_CLOSED` or `WORK_ORDER_CANCELLED`. The one exception is cancelling an order already cancelled (see Statuses).
- **Archived clients and vehicles:** an open order keeps working after its client or vehicle is archived. Archiving only stops new orders and the acceptance of drafts (spec §15 case 6).

### Statuses: `change_work_order_status` (WO-004, WO-008)

The statuses show as «Черновик», «Принят», «Диагностика», «Ожидает согласования», «Ожидает запчастей», «В работе», «Контроль качества», «Готов к выдаче», «Закрыт», «Приостановлен» and «Отменён».

`accepted` is the intake. The work stages are `diagnostics`, `awaiting_approval`, `awaiting_parts` and `in_progress`, and an order skips those it doesn't need: maintenance often goes from `accepted` to `in_progress`.

| From | To |
|---|---|
| `draft` | `accepted`: intake (see below) |
| `accepted` | a work stage |
| a work stage | another work stage; `quality_check` |
| `quality_check` | `ready`; a work stage, when the check fails |
| `ready` | `closed`, by closing; a work stage, when the client finds something at handover |
| `accepted`, a work stage, `quality_check` or `ready` | `on_hold`, with a reason |
| `on_hold` | the status it was put on hold from; a work stage |
| any status but `closed` and `cancelled` | `cancelled`, by cancelling, with a reason |

- **The rules** live in `packages/domain` (architecture §9). Any other move is 422 `TRANSITION_NOT_ALLOWED`, and changes nothing. `closed` or `cancelled` sent to the status route is 400 `VALIDATION_FAILED`: they have routes of their own.
- **Nothing goes back to `accepted`** (decision 11), but «Возобновить» of an order put on hold from it: `accepted` means the vehicle was taken in. An order that waits again goes on hold, or to a work stage.
- **Accepting a draft** is intake:
  - it needs `work_orders.create` as well as `work_orders.status`, so a mechanic doesn't accept one: 403 `FORBIDDEN`;
  - it runs the client–vehicle check again, since the vehicle may have changed hands since the draft;
  - it sets `accepted_at`.
  - The app never offers it: intake stays in the browser.
- **The quality check (WO-013):** `ready` is reached only through `quality_check` (decision 6). Whoever holds `work_orders.status` passes it, the mechanic who did the work included (decision 6), and its history entry records who.
- **Approval:** no status needs an approved estimate (decision 2).
- **Each change** writes a `work_order_status_history` entry, with the old and new status, the author, the time and the comment, in the transaction that changes the status.
- **On hold:** `held_from` keeps the status, and «Возобновить» goes back to it. Cancelling an order on hold clears it.
- **`nextStatuses`:** the card lists the statuses this caller may move the order to now, by the rules and their permissions, closing and cancelling included. So the app needs no copy of the rules.
  - `closed` is listed for a `ready` order whether or not it can close yet. Closing then says what is missing: 422 `RESPONSIBLE_REQUIRED` or `ITEM_UNPRICED`.
- **Buttons,** the same on the web and in the app, one per target:

  | Target | Button |
  |---|---|
  | `accepted` | «Принять технику» |
  | `diagnostics` | «На диагностику» |
  | `awaiting_approval` | «Ждём согласования» |
  | `awaiting_parts` | «Ждём запчасти» |
  | `in_progress` | «В работу», also after a failed check or at handover |
  | `quality_check` | «На контроль качества» |
  | `ready` | «Готов к выдаче» |
  | `on_hold` | «Приостановить», which asks for «Причина» |
  | the status it was held from, on an order `on_hold` | «Возобновить», shown once, in place of that status's own button |
  | `closed` | «Закрыть заказ» (see Closing) |
  | `cancelled` | «Отменить заказ», which asks for «Причина» |

  - A client shows a status it doesn't know as «Другой статус», and offers no button for a target it doesn't know.
- **Versions:** a status change carries the order's `version`: 409 `CONFLICT` on a mismatch. Moving an order to the status it already has answers with the order as it is, whatever its version.
- **Cancelling:**
  - It needs `work_orders.cancel` (decision 8) and a reason, and sets `cancelled_at`.
  - Cancelling an order already cancelled answers with it as it is, whatever its version. A closed one is 422 `WORK_ORDER_CLOSED`.
  - A cancelled order keeps its number, lines and history, leaves the open list, and is no part of the service history.
  - Once payments exist, that module decides what an order with payments needs first.

### Lines (WO-006, spec §9.5)

- **Labor from the price list:** the request names an active service, `serviceId`, and may add a `price`.
  - The line copies the service's name, unit and price: the snapshot, which a later change to the price list never touches. The request sends no name or unit.
  - Without a `price`, the line takes the current list price.
  - A service priced 0, which means a price agreed for each order ([services](services.md)), gives its line none, unless a holder of `work_orders.prices` sends one, 0 included.
  - An unknown service is 422 `SERVICE_NOT_FOUND`, and an archived one 422 `SERVICE_ARCHIVED`.
- **Free-text labor:** a name and a unit of its own, for work the price list lacks (spec §5 B: operations "from a template or manually").
- **Materials:** in R1 a part, material or consumable is a free-text line, with no product and no effect on stock (decision 4). Products, stock and the write-off to a work order (INV-004) come in R2, which decides how lines link to products; R1's lines stay as they are.
- **Editing a line** changes its quantity, price, discount, comment and performer, and the name and unit of a free-text or material line. A price-list line's name and unit are the snapshot, and no line's kind or service ever changes.
- **Refused outright,** with 400 `VALIDATION_FAILED` on the field: clearing a price, a performer on a material line, and a new name or unit for a price-list line.
- **Amounts,** in `packages/domain`, with one rounding per line (architecture §9):
  - A line's amount is price × quantity / 1000 × (10,000 − discount) / 10,000, computed exactly in BigInt and rounded once, half up, to the kopeck. Its undiscounted amount is price × quantity / 1000, rounded the same way, and its discount is the difference. So 333.33 ₽ × 1 with 10% off is 29,999.7 kopecks, rounded to 300.00 ₽, with a discount of 33.33 ₽.
  - The order's total is the sum of its priced lines' amounts, with no rounding of its own. The card also sums the undiscounted amounts and the discounts.
  - Clients never send an amount or a total: no request schema has one.
- **Prices and discounts (decision 3):** only a holder of `work_orders.prices` sets a price or a discount. Without it, a user with `work_orders.edit`:
  - adds a price-list line at its list price only. A `price` sent with a service must equal its current list price, and a service priced 0 takes none: 403 `FORBIDDEN` otherwise;
  - adds their own lines, free-text labor and materials, without a price: sending one is 403 `FORBIDDEN`;
  - gives no discount, and changes no price.
  - A price or discount sent unchanged needs no `work_orders.prices`. The web sends neither for a user without it, and a line change sends only the fields changed.
- **What (b) leaves to `work_orders.edit`:** a priced line's quantity, a free-text line's name and unit, and removing any line. Only the change log records these; decision 3 (f) would reserve them to `work_orders.prices` once a line has a price.
- **The receptionist's prices** have no cap: any price, and discounts up to 100 % (decision 12). A workshop that wants to limit who prices gives staff sets of its own without `work_orders.prices` ([users](users.md) decision 1).
- **A line without a price:**
  - A line from a service priced 0, unless priced as above, has none. So has a line added without a price by a user without `work_orders.prices`.
  - Its `price` and `amount` are null. It shows «Цена не указана», and counts in no total.
  - Recording an estimate and closing refuse an order with such a line: 422 `ITEM_UNPRICED`.
  - A holder of `work_orders.prices` prices it. A price once set is changed, never cleared. 0 is a price, such as for warranty work.
- **Performers:** a labor line's performer must be assigned to the order: 422 `PERFORMER_NOT_ASSIGNED`. It is checked only when a line's performer is set or changed, so unassigning someone later leaves their lines naming them.
- **Limits:** at most 300 lines per order: 422 `TOO_MANY_ITEMS`. With the limits on price and quantity, every total stays a safe integer (see Data).
- **Each line change** raises the order's `version`, recomputes its `total` and writes an audit entry, in one transaction.
  - Removing a line needs only `work_orders.edit`: work that isn't needed leaves the order, and the change log keeps the line's values.
  - Lines have no done flags in R1.
- **Unknown kinds:** a client lists a line of a kind it doesn't know under «Запчасти и материалы». `kind` is a plain string in responses, as a vehicle's `unit` is.

### Estimates: `approve_estimate` (WO-009, WO-010)

- **Three amounts** (spec §6, CLAUDE.md):
  - **the proposed estimate,** stored when a decision is recorded: each version keeps the total and the lines put to the client, approved or declined. Until then it is the order's live lines and total, and the printed «Заказ-наряд» is its record. Under decision 2 (a) an order may close with no version, so with no stored proposed estimate;
  - **the approved estimate:** the newest version whose decision is `approved`;
  - **the actual total:** `work_orders.total`, frozen at closing.
- **Recording a decision:**
  - It carries the order's `version`, so that the client decides on the lines the user saw, and an `Idempotency-Key`. It answers 201 with the card.
  - It records the next version, with the total, the lines, the decision (`approved` or `declined`), the method, a comment, the author and the time.
  - It works in any open status. An order without lines is 422 `ESTIMATE_EMPTY`, and one with a line without a price 422 `ITEM_UNPRICED`.
- **No version is raised:** an approval is a record beside the order, not a change to it. So two users who record a decision at once both land, as two versions. With 2–5 staff (spec §0) that is rare, and accepted: the versions show both.
- **No status changes with it:** the user moves the order on as the client decided.
- **Methods:** «Лично», «По телефону» or «В мессенджере». A client shows a method it doesn't know as «Другой способ», and a decision it doesn't know as «Другое решение»: both are plain strings in responses. R1 captures no signature (spec §19 Q10; decision 10).
- **Lines after approval** count in the actual total.
  - The card marks «не согласовано» on each line missing from the newest approved version, or whose amount changed since.
  - When the total exceeds the approved amount, it shows the difference: «Сверх согласованного: +1 500,00 ₽». At or below it, only the marks show.
  - A new approval covers them as the next version; earlier versions never change.
- **A declined estimate** leaves the order as it is: the user removes the lines the client declined, or cancels the order.
  - When the newest version was declined after an approved one, the card shows both: «Согласовано 02.01.2027, по телефону: 10 000,00 ₽» and «Клиент отказался 03.01.2027 от сметы на 12 000,00 ₽». The marks follow the approved version.

### Assignments (WO-007)

- **Who:** one responsible person, and up to 10 performers. `performerIds` holds at most 10 ids, duplicates included (400 `VALIDATION_FAILED` otherwise); a duplicate then counts once, and their order doesn't matter. One user can be both.
- **Who can be assigned:** an active user who holds `work_orders.read`, so that they see the order. [Users](users.md) gives them: `activeUsersHolding(db, workshopId, 'work_orders.read')`, which counts implied codes, so `work_orders.read_all` qualifies too.
  - Anyone else is 422 `ASSIGNEE_NOT_ALLOWED`.
  - Only the users a request adds are checked: someone assigned earlier, since deactivated or without the permission, stays while requests keep them.
- **Setting them:** one request replaces the responsible person and the performers, with the order's `version`.
  - One that changes nothing answers with the order as it is, whatever its version, so a retry after a lost answer is safe.
  - A replace keeps the rows of users who stay, with their `assigned_by` and `assigned_at`, and adds and deletes only the difference.
- **My orders:** the open orders a user is assigned to, as responsible person or performer: «Мои заказы» in the app, and a filter on the web.
- **Required to close:** the responsible person (spec §17: a work order has one). Until one is assigned, the list shows «Не назначен».
  - One since deactivated still counts: the order records who answered for it.
  - The card marks a deactivated assignee «учётная запись отключена», so the receptionist gives their open orders to someone else.
- **Audit:** each change records the users' ids, the author and the time (spec §6).

### Comments and photos

- **Comments:** text from a user with `work_orders.comment`, with an `Idempotency-Key`, so that the app's upload queue can retry; never changed or removed.
- **Photos (WO-011)** come with photos and documents (spec §9.14), in its own feature spec later in R1:
  - `attachments` of entity type `work_order`, of kinds such as intake, damage, before and after;
  - whoever sees an order sees its files, and attaching one needs `work_orders.comment`;
  - files are served only through `GET /api/v1/files/{id}` after those checks (spec §15 case 10), and the app uploads them through its queue.
  - Until then the card has no photos.
- **In any status:** comments and photos annotate an order and aren't part of the document, so a closed or cancelled order takes them too. They never change the order's row or its `version`.

### Closing: `close_work_order`

- **From `ready` only** (otherwise 422 `TRANSITION_NOT_ALLOWED`), with the order's `version` and an `Idempotency-Key`.
- **Required:** a responsible person (422 `RESPONSIBLE_REQUIRED`) and a price on every line (422 `ITEM_UNPRICED`). An order with no lines closes, at 0. Spec §19 Q15 may add more.
- **Effects,** in one transaction: `closed`, `closed_at`, the total frozen, a status history entry and an audit entry. The database then refuses any change to the order, its lines, its assignments and its approvals.
- **Closing isn't payment** (spec §9.4): it records none. Once payments exist, the card shows what was paid and the debt, from `register_payment`'s payments.
- **Reopening:** none (decision 7). Rework is a new order; money is corrected by a refund, with payments.

### Service history (WO-014, VEH-007, CLI-004)

- **The vehicle's card,** «История обслуживания»: the vehicle's closed orders, whoever their client, since each vehicle has one digital history (spec §1). Each shows the closing date, number, type, the readings entered with the order, and the total.
- **The client's card,** «Заказ-наряды»: the client's orders in every status.
- **Order:** both newest first, by number.
- **Only closed orders are history** (spec §3.2), never a draft or a cancelled order.
- Both cards read the list route with filters, within the caller's scope (decision 5).

### Concurrency, retries and audit

- **One version per order:** every change to the order, its lines and its assignments raises it, and carries the `version` it read. A mismatch answers 409 `CONFLICT` and changes nothing.
  - Status changes and added lines carry it too. It is the simpler rule for R1: with 2–5 staff (spec §0) two people rarely work one order at once.
  - The clashes that do happen are what it catches: lines edited on one PC while another edits the header, or a status tapped on a phone while a PC edits.
  - Comments and approvals raise no version.
- **Keys:** creating an order, adding a line, recording a decision, closing and commenting take an `Idempotency-Key`, through `postOnce`, under the spec §11 names where there is one.
  - `operations` keeps only the order's id, or a comment's, and a retry answers with the card, or the comment, as it is now (architecture §11).
  - **A stored key answers before the scope check,** but never with a card the caller can no longer see. An order's mutation then answers 404 `NOT_FOUND`, and a comment answers with the comment, its author's own.
  - The request `postOnce` compares includes the path's ids, so a key reused on another order gets 422 `IDEMPOTENCY_KEY_REUSED`, not the first order's answer.
  - A refusal, such as 409 or 422, rolls back and is never stored, so the same key works once its cause is gone.
- **Dialogs and 409:** nothing is sent again by itself. The dialog shows the conflict with «Загрузить заново», which reads the card again. Then:
  - a dialog that adds a line keeps its input and its key, and the user presses its button again;
  - a dialog that edits the order's fields or a line starts over from the card as it is now, as for [clients](clients.md), so that the user sees the other change before repeating theirs;
  - the approval and closing dialogs show the new «Смета» or «Итог», and send nothing until the user presses «Зафиксировать» or «Закрыть заказ» again: «Смету изменили: теперь 14 000,00 ₽. Уточните решение клиента.» or «Итог изменился: теперь 14 000,00 ₽. Проверьте заказ и закройте его снова.»
- **After a lost answer:** a dialog first sends again exactly what it sent, under the same key. A first try that went through thus gets its stored answer.
  - A changed input gets a new key, sent with the version last read where the request has one. A first try that went through then turns it into a 409, never a duplicate.
  - Each mutation then behaves so:

  | Mutation | Sent again unchanged | The web then |
  |---|---|---|
  | Create | The same key gets the order it made | Keeps the key for exactly the input it was made for. Only the button pressed, «Принять технику» or «Сохранить черновик», stays enabled until the server answers, so the other can't create a second order under a new key |
  | Edit the order, change a line | If the first try went through, the version has moved: 409 `CONFLICT`, even though the edit would now change nothing | Reads the card again. If it holds the change, the change counts as saved, as for [clients](clients.md); otherwise the conflict shows |
  | Add a line, record a decision, close, comment | The same key gets the stored answer | Shows it as saved |
  | Remove a line | The line is gone: 404 `NOT_FOUND`, which the server checks before the version | Reads the card again, on 404 or 409. A line that is gone counts as removed |
  | Set the assignments | One that now changes nothing answers with the order as it is, whatever its version | Shows it as saved |
  | Change the status, cancel | The order has that status already: it answers as it is, whatever its version | Shows it as saved |

- **Order of checks,** for a request that changes an order or comments on it:
  1. the schema (400) and the route's codes (403);
  2. an unknown order, or another workshop's (404);
  3. a stored `Idempotency-Key`'s answer (see Keys);
  4. an order outside the scope, or a line not of the order (404);
  5. a closed or cancelled order (422 `WORK_ORDER_CLOSED` or `WORK_ORDER_CANCELLED`), but for a comment, and for a repeated cancel, which answers with the order;
  6. the no-op answers of a status change, a cancel and the assignments, whatever the version;
  7. the codes the use case checks (403);
  8. the `version` (409), which an edit checks even when it changes nothing;
  9. the other refusals: the 422s, `TRANSITION_NOT_ALLOWED` included, and the 400s that depend on the stored order or line, such as a new name for a price-list line or a new condition for an accepted order.
- **Transactions:** each mutation is one synchronous transaction.
- **Audit:** every change writes an entry under the order (`entity_type` `work_order`, its id), in its transaction, with the author and the time.
  - The entries: `work_order.created`, `.updated`, `.item_added`, `.item_changed`, `.item_removed`, `.assignments_changed`, `.status_changed`, `.estimate_recorded`, `.closed`, `.cancelled` and `.comment_added`.
  - Closing and cancelling write only `.closed` and `.cancelled`, each with the old and new status, not a `.status_changed` as well.
  - **With their values:** the type, the status, the client's and the vehicle's ids, the due date and the total; a line's kind, service, name, unit, quantity, price, discount, amount and performer; the assignees' ids; an estimate's version, decision, method and amount.
  - **By name only,** as `[null, null]`, since they can hold personal data: the complaint, the condition, the diagnostics, the result, the recommendations, line comments, reasons, and the text of comments and approvals. The change log shows them as «изменено».

## Permissions

New catalog codes in `packages/domain/src/permissions.ts`:

| Code | Lets the user |
|---|---|
| `work_orders.read` | see the orders in their scope (below): the list, the card, its histories, the comments and the print views. Every work-order route requires it |
| `work_orders.read_all` | widen the scope to every work order. It implies `work_orders.read`: `packages/domain` records the implication, and the server adds the implied code to a caller's permissions |
| `work_orders.create` | create a work order, and accept a draft |
| `work_orders.edit` | change an open order's fields and add, change and remove its lines, without prices (decision 3) |
| `work_orders.prices` | set a line's price and discount (decisions 3 and 12) |
| `work_orders.assign` | set the responsible person and the performers |
| `work_orders.status` | move an open order between statuses, on hold and back |
| `work_orders.approve` | record the client's decision on an estimate |
| `work_orders.close` | close a work order |
| `work_orders.cancel` | cancel a work order (decision 8) |
| `work_orders.comment` | add comments, and photos with the files module |
| `workshop.edit` | change the workshop's print details (decision 9) |
| `audit.read` | see the audit log: here, a work order's change log. Spec §12 keeps audit under its own permission; spec §2 gives it to the owner, and decision 13 to the receptionist as well |

**Names,** in [users](users.md)' format. The contracts PR adds them to `packages/i18n`, whose test fails on a code without one:

| Area | Code | Name |
|---|---|---|
| «Заказ-наряды» | `work_orders.read`, `.read_all` | «Просмотр своих заказ-нарядов», «Просмотр всех заказ-нарядов» |
| «Заказ-наряды» | `work_orders.create`, `.edit`, `.prices` | «Создание заказ-нарядов и приёмка техники», «Изменение заказ-нарядов и строк, без цен», «Цены и скидки в заказ-нарядах» |
| «Заказ-наряды» | `work_orders.assign`, `.status`, `.approve` | «Назначение ответственного и исполнителей», «Смена статусов заказ-нарядов», «Решение клиента по смете» |
| «Заказ-наряды» | `work_orders.close`, `.cancel`, `.comment` | «Закрытие заказ-нарядов», «Отмена заказ-нарядов», «Комментарии к заказ-нарядам» |
| «Мастерская» | `workshop.edit` | «Реквизиты для печати» |
| «Мастерская» | `audit.read` | «Журнал изменений» |

**Scope (decision 5):**
- **Without `work_orders.read_all`,** a caller sees the orders they are assigned to or created.
- **The vehicle's history:** they also see, to read and comment on, the closed orders of a vehicle with an open order assigned to them. On those, `client` is null in the card and the list, and the search by the client's name or phone leaves them out: their client may be a previous owner (decision 15).
- **Outside the scope:** every route naming an order answers 404 `NOT_FOUND`, mutations and comments included. A reading naming one gets 422 `WORK_ORDER_NOT_FOUND`.

| Preset | Codes |
|---|---|
| Owner | all |
| Receptionist | every `work_orders.*` code, with no cap on prices (decision 12), and `audit.read`, for the change log (decision 13) |
| Mechanic | `work_orders.read`, `work_orders.edit`, `work_orders.status`, `work_orders.comment` (decisions 3 and 5). With `edit`, a mechanic records the diagnostics and the result, and may change the type, the complaint and the due date too; the change log shows who did |
| Seller/storekeeper | none in R1. R2 decides what parts sales and the write-off to a work order need |
| Finance | `work_orders.read_all`: which orders were charged what |

**Money on a work order (spec §15 case 1):**
- **Prices and totals** are what the client is charged: the receptionist quotes them, and spec §9.15 gates only unpaid amounts. Whoever sees an order sees them.
- **Finance fields** are the paid amount, the debt and the payments. The payments module adds them to the card and the list, and removes them from responses for a caller without its read permission.
- **Cost fields:** none in R1. R2's lines from stock bring a cost, under a cost permission.

## API

| Route | Requires | Does |
|---|---|---|
| `GET /api/v1/work-orders` | `work_orders.read` | The list: see below |
| `POST /api/v1/work-orders` | `work_orders.read`, `work_orders.create`; `work_orders.assign` to name assignees; `readings.create` for readings, and `readings.lower` for one out of order | `create_work_order`. Requires an `Idempotency-Key`. Answers 201 |
| `GET /api/v1/work-orders/assignees` | `work_orders.read` | The users who can be assigned, from `activeUsersHolding`, in name order: `{ users: [{ id, name }] }` |
| `GET /api/v1/work-orders/{workOrderId}` | `work_orders.read` | The card: see below |
| `PATCH /api/v1/work-orders/{workOrderId}` | `work_orders.read`, `work_orders.edit` | Changes the fields sent, with `version`. An empty string or null clears a text field |
| `POST /api/v1/work-orders/{workOrderId}/items` | `work_orders.read`, `work_orders.edit`; `work_orders.prices` for a price or a discount | Adds a line: its `kind`; a `serviceId`, or a `name` and `unit`; an optional `price`; the `quantity`; an optional `discountBp`, `comment` and `performerId`; and the order's `version`. Requires an `Idempotency-Key` |
| `PATCH /api/v1/work-orders/{workOrderId}/items/{itemId}` | `work_orders.read`, `work_orders.edit`; `work_orders.prices` for a price or a discount | Changes the fields of a line that Lines allows, with the order's `version` |
| `DELETE /api/v1/work-orders/{workOrderId}/items/{itemId}` | `work_orders.read`, `work_orders.edit` | Removes a line, with the order's `version` as a query parameter |
| `PUT /api/v1/work-orders/{workOrderId}/assignments` | `work_orders.read`, `work_orders.assign` | `{ version, responsibleId, performerIds }`: replaces both |
| `POST /api/v1/work-orders/{workOrderId}/status` | `work_orders.read`, `work_orders.status`; `work_orders.create` to accept a draft | `change_work_order_status`: `{ version, status, comment }`, to any status but `closed` and `cancelled` |
| `POST /api/v1/work-orders/{workOrderId}/cancel` | `work_orders.read`, `work_orders.cancel` | `{ version, reason }` |
| `POST /api/v1/work-orders/{workOrderId}/approvals` | `work_orders.read`, `work_orders.approve` | `approve_estimate`: `{ version, decision, method, comment }`. Requires an `Idempotency-Key`. Answers 201 |
| `GET /api/v1/work-orders/{workOrderId}/approvals` | `work_orders.read` | The versions, with their lines |
| `POST /api/v1/work-orders/{workOrderId}/close` | `work_orders.read`, `work_orders.close` | `close_work_order`: `{ version }`. Requires an `Idempotency-Key` |
| `GET /api/v1/work-orders/{workOrderId}/status-history` | `work_orders.read` | The status history, with the authors and the reasons |
| `GET /api/v1/work-orders/{workOrderId}/comments` | `work_orders.read` | The comments, with their authors |
| `POST /api/v1/work-orders/{workOrderId}/comments` | `work_orders.read`, `work_orders.comment` | Adds one: `{ text }`. Requires an `Idempotency-Key`. Answers 201 with the comment |
| `GET /api/v1/work-orders/{workOrderId}/changes` | `work_orders.read`, `audit.read` | The change log: the order's audit entries, with their authors |
| `GET /api/v1/workshop` | `workshop.edit` | `{ name, printDetails, version }`, for the settings form |
| `PATCH /api/v1/workshop` | `workshop.edit` | `{ version, printDetails }`: null or a blank string clears it |

- **Requires:** a route declares the codes before «;» in the table. Those after it are checked by the use case when the request needs them, with 403 `FORBIDDEN`.
- **Answers:** every route that changes an order answers with its card (`WorkOrder`), as `GET` does: its `version`, its sums and `nextStatuses`. So no client needs a second read.
- **The list:**
  - **Filters:** `query`, `status`, `type`, `assigneeId`, `clientId` and `vehicleId`, with `limit` and `cursor`.
    - `status` takes status codes, comma-separated; or `open`, the default, for every status but `closed` and `cancelled`; or `active`, for the open ones but `draft`, as the app asks; or `all`. `type` takes codes the same way, since the generated Kotlin client takes only plain query parameters.
    - `assigneeId` is a user's id, or `me`.
  - **`query`** finds an order in three ways:
    - by its number: digits, with an optional «№» or `#`, matched exactly;
    - by its client, as client search finds one: words of the name, or at least 3 digits of the phone;
    - by its vehicle, as vehicle search finds one: the VIN or registration, or words of the make and model.
    - A query of digits alone tries all three: the order with that number comes first, on the first page only, then the rest; later pages leave it out. Orders of archived clients and vehicles are found too.
  - **Scope:** a caller without `work_orders.read_all` gets only their scope.
  - **Paging** as for clients, newest first, by number: the cursor holds the last number.
  - **Rows:**
    - the id, number, type and status;
    - the client's id and name, or null (decision 15), and the vehicle's id, title and registration;
    - the responsible person;
    - the due date, and `overdue`: `due_on` is before today in the workshop's timezone, and the order is open and neither `ready` nor on hold from `ready`;
    - the intake and closing times, and the total;
    - the readings entered with the order: the newest mileage, with its unit, and the newest engine hours.
- **The card:**
  - the order's fields and `version`;
  - the status, with `heldFrom`, and the newest status change: when, by whom, and its reason, such as the hold's;
  - the client (id, name, phone, archived), or null on an order the caller sees only as the vehicle's history (decision 15). The schema makes it nullable from the start, so that the decision changes nothing in the contract;
  - the vehicle (id, make, model, year, VIN, registration, archived, newest readings), and the readings entered with the order;
  - the lines, each with its undiscounted amount, discount, amount and `approved`: whether the newest approved version holds it at that amount, null before any approval. A line without a price has null amounts;
  - the sums, the number of lines without a price, the newest approved estimate and the newest decision;
  - the assignees, each with `id`, `name` and `active`, and `nextStatuses`.
- **Histories:** the status history (`WorkOrderStatusPage`), the approvals with their lines (`WorkOrderApprovalPage`), the comments (`WorkOrderCommentPage`) and the change log (`WorkOrderChangePage`). Each is paged: `{ items, nextCursor }`, newest first, with `limit` (50 by default, at most 200) and `cursor`, as named objects for the Kotlin generator.
- **Numbers:** money, quantities and discounts cross the API as integers: kopecks, thousandths and basis points. The clients parse and format them through `packages/domain` and `packages/i18n`.
- **Scanning (`POST /api/v1/scan/resolve`):** a workshop label `MS1:work_order:<id>` resolves to its order, in any status, for a caller who can see it; anyone else gets no match.
  - The id is looked up in lower case, as a vehicle label's is, since a USB scanner may turn the case of letters around.
  - The match's entity is `work_order`, as the app's scan code and tests already name it.
  - Its title is the number, in digits, which the clients show as «Заказ-наряд № 125»: the server writes no Russian.
- **Readings (vehicles module, additive):** `POST /api/v1/vehicles/{vehicleId}/readings` takes an optional `workOrderId`.
  - The reading's source is then that order, which must be an open order of this vehicle in the caller's scope: 422 `WORK_ORDER_NOT_FOUND` otherwise.
  - Readings in responses gain `workOrderId`, null for one entered by hand.
- **The workshop:**
  - The session's `workshop` gains an optional `printDetails`, as it gained `currency`: an older server sends none.
  - A change to the print details writes a `workshop.updated` audit entry under the workshop (`entity_type` `workshop`, its id), the text by name only: `printDetails` as `[null, null]`. A save that changes nothing answers as it is, with no new `version` and no entry, and its `version` must still match.
- **Errors:**
  - An unknown id, another workshop's order, an order outside the caller's scope, and a line not of the order are all 404 `NOT_FOUND`.
  - New error codes, all 422: `VEHICLE_NOT_FOUND`, `VEHICLE_NOT_OF_CLIENT`, `TRANSITION_NOT_ALLOWED`, `WORK_ORDER_CLOSED`, `WORK_ORDER_CANCELLED`, `RESPONSIBLE_REQUIRED`, `ASSIGNEE_NOT_ALLOWED`, `PERFORMER_NOT_ASSIGNED`, `ESTIMATE_EMPTY`, `ITEM_UNPRICED`, `TOO_MANY_ITEMS`, `WORK_ORDER_NOT_FOUND` and `SERVICE_NOT_FOUND`.
  - Reused: `CLIENT_NOT_FOUND`, `CLIENT_ARCHIVED`, `VEHICLE_ARCHIVED`, `SERVICE_ARCHIVED`, `REASON_REQUIRED`, `CONFLICT` and `IDEMPOTENCY_KEY_REUSED`.

## Web

- **«Заказы», the list:**
  - the search field «Номер, клиент, телефон, VIN, госномер, марка или модель»;
  - the filters «Статус» («Открытые» by default, each status, «Закрытые», «Отменённые» or «Все»), «Тип» and «Исполнитель» («Мои», or a user);
  - the button «Новый заказ».
  - Rows show the number, the status, the type, the client, the vehicle and its registration, the responsible person, the due date, and the total. An overdue order's date is red, with «Просрочен». A hidden client shows as «Клиент скрыт». At 360 px the rows become cards.
  - Empty: «Открытых заказов нет», or «Ничего не найдено» with a search or a filter.
- **«Новый заказ-наряд»,** also from a client's or a vehicle's card, which fills in what it knows:
  - «Клиент», a search picker, with «Новый клиент»; «Техника»: the client's active vehicles, with «Добавить технику». Picking a vehicle first fills in its client;
  - «Тип», the complaint under its type's label, and «Состояние при приёмке»;
  - «Пробег» and «Моточасы», with the newest reading beside them: «Последнее: 12 345 км, 01.12.2026»;
  - «Плановый срок», «Ответственный» and «Исполнители»; «Принять технику», «Сохранить черновик» and «Отмена».
  - **Readings and drafts:** while a reading is filled in, «Сохранить черновик» is unavailable, with the hint «Черновик сохраняется без показаний: их вносят при приёмке.»
  - **Readings out of order:** the form checks a reading against the newest before it saves, with the words of the vehicles' reading dialog. A lower value asks a user with `readings.lower` for «Причина»: «Это меньше предыдущего показания (12 345 км, 01.12.2026). Укажите причину.» Without it, the form says «Нет права вносить такое показание. Обратитесь к владельцу.», and offers «Сохранить без показания», which clears the field and saves the order.
  - **The client or the vehicle gone:** «Клиента перенесли в архив. Выберите другого или верните его из архива.», «Технику перенесли в архив. Выберите другую или верните её из архива.», and, for one not found, «Клиент не найден. Выберите его заново.» or «Техника не найдена. Выберите её заново.»
  - The pickers need `clients.read` and `vehicles.read`, which the receptionist holds. The form works at 360 px, in one column.
- **The card:**
  - the title «Заказ-наряд № 125», the status, the type, «Принят 02.01.2027 10:15» and «Срок 05.01.2027». An order on hold says why: «Приостановлен: ждём решения клиента»;
  - the client, as a link with `clients.read` and as text without it, with the phone; «Клиент скрыт: заказ из истории техники» when `client` is null. The vehicle as a link, with its VIN and registration; the readings entered with the order, and «Внести показание» with `readings.create`, which sends the order's id with the reading;
  - the complaint under its type's label, «Состояние при приёмке», «Диагностика», «Результат» and «Рекомендации», with «Изменить». Once the order is accepted, «Состояние при приёмке» is read-only, with the hint «Состояние при приёмке не меняется. Дополнения пишите в комментариях.»;
  - «Работы» and «Запчасти и материалы»: each line's name, quantity and unit, price, discount, amount and performer, with «Добавить из прайс-листа», «Добавить работу» and «Добавить запчасть или материал». At 360 px each line is a card. Empty: «Строк пока нет»;
  - «Итого без скидки», «Скидка» and «Итого». A line without a price shows «Цена не указана», and the sums say so with `plural()` from `packages/i18n`: «1 строка без цены не вошла в итог», «2 строки без цены не вошли в итог», «5 строк без цены не вошли в итог»;
  - «Согласование»: «Согласовано 02.01.2027, по телефону: 10 000,00 ₽», or «Клиент отказался 03.01.2027 от сметы на 12 000,00 ₽», or both when a later version was declined (see Estimates), or «Смета не согласована»; «Сверх согласованного: +1 500,00 ₽», with «не согласовано» on those lines; «Зафиксировать решение клиента» and «Версии сметы»;
  - «Ответственный» and «Исполнители», with «Изменить». A deactivated assignee shows «учётная запись отключена»;
  - a button for each status in `nextStatuses`, as Statuses names them;
  - «Печать»: «Заказ-наряд», «Акт выполненных работ» or «Бирка»;
  - «Комментарии» (empty: «Комментариев пока нет»), «История статусов», and «Журнал изменений» for a user with `audit.read`.
  - A closed order says «Заказ закрыт 05.01.2027», and offers only printing and comments. A cancelled one says why: «Заказ отменён: клиент передумал».
- **«Журнал изменений»:** each entry's time, author and action:
  - «Заказ создан», «Изменены поля», «Добавлена строка», «Изменена строка», «Удалена строка», «Изменены ответственный и исполнители», «Изменён статус», «Зафиксировано решение по смете», «Заказ закрыт», «Заказ отменён» and «Добавлен комментарий», one per action; «Другое изменение» for an action it doesn't know;
  - the fields under the card's labels, with their values before and after, or «изменено» for those recorded by name only. A removed line shows its name, quantity, price and amount.
- **Dialogs and their buttons:**
  - editing the fields, or the assignments: «Сохранить» and «Отмена»;
  - the line dialog: «Добавить» and «Отмена», or «Сохранить» and «Отмена» for a line that exists; removing a line asks «Удалить строку «Замена масла»?», with «Удалить» and «Отмена»;
  - the approval dialog: «Зафиксировать» and «Отмена»;
  - closing: «Закрыть заказ» and «Отмена»; cancelling: «Отменить заказ» and «Не отменять»; putting on hold: «Приостановить» and «Отмена».
  - A save that changes nothing still asks the server, sending the `version` alone, as for clients.
- **The line dialog:**
  - «Услуга», a price-list picker showing each service's name, category and price, with «цена в заказе» for a price of 0, as the price list shows it; left empty for a free-text line;
  - «Наименование», «Количество», «Единица» («Услуга», «Час», «Штука», «Комплект» or «Литр», as the price list's form names them; the lines show «усл.», «ч», «шт.», «компл.» and «л»), «Цена» and «Скидка, %». A price-list line's name and unit are read-only;
  - «Исполнитель», on labor lines only: one of the order's assignees, by default its only performer, or else the responsible person; «Комментарий».
  - **Without `work_orders.prices`:** a price-list line shows its list price, read-only; the user's own lines, and a service priced 0, say «Цену укажет приёмщик или владелец»; «Скидка, %» is hidden.
  - **Errors:** «Укажите наименование.»; «Количество — от 0,001 до 1 000.»; the price in the price list's words, «Цена — это рубли и копейки, например 1 500,50.», «Цена не может быть меньше нуля.» and «Цена не может быть больше 99 999 999,99 ₽.»; «Скидка — от 0 до 100 %.»
- **The approval dialog:** «Смета: 12 500,00 ₽»; «Решение клиента»: «Согласовано» or «Отказ»; «Способ»: «Лично», «По телефону» or «В мессенджере»; «Комментарий», such as who agreed.
- **Status dialogs:** «Приостановить» and «Отменить заказ» ask for «Причина». Closing asks: «Закрыть заказ № 125? Итог 12 500,00 ₽ будет зафиксирован, и заказ больше нельзя будет изменить. Оплата учитывается отдельно.»
- **Print views (WO-012):** HTML pages with `@page A4`, printed with `window.print()`, from whose dialog «Сохранить как PDF» makes a PDF (architecture §12).
  - **The heading:** the workshop's name and its print details as they are when printed, so a reprint of an old order shows today's (decision 9).
  - **«Заказ-наряд»,** in any status:
    - «Заказ-наряд № 125 от 02.01.2027», the intake date. An order never accepted carries its creation date, and a cancelled order's print says «Отменён» under the title;
    - the client and phone; the vehicle with its VIN, registration and the readings at intake;
    - the type, due date, responsible person, the complaint under its type's label, and the condition;
    - the lines and sums, as «Предварительная стоимость» until the order is closed, and the approved estimate, if any;
    - the signature lines «Технику сдал» and «Технику принял», and the order's QR label in a corner.
  - **«Акт выполненных работ»,** for a `ready` or `closed` order:
    - «Акт выполненных работ от 05.01.2027 по заказ-наряду № 125 от 02.01.2027»: the closing date, or the date printed for a `ready` order, then the order's own date;
    - the client and phone; the vehicle with its VIN, registration and the readings entered with the order;
    - the lines under «Выполненные работы» and «Запчасти и материалы», and the sums; the result and the recommendations;
    - the signature lines «Работы сдал» and «Работы принял».
    - With payments, «Оплачено» and «Долг» for a user who may see them.
  - **«Бирка»,** for the keys or the vehicle (decision 16):
    - the number, the vehicle and its registration, and the QR code of `MS1:work_order:<id>`;
    - cells of 70 × 37 mm, of an A4 sheet of 24 stickers, 3 × 8 (architecture O7), printed with `@page { size: A4; margin: 0 }`; each cell keeps its content 4 mm inside;
    - «Количество» (2 by default: the keys and the vehicle) fills that many cells, from «Начать с ячейки» (1–24), so a used sheet serves again;
    - no client data: it hangs where anyone can read it.
- **«Настройки» → «Реквизиты для печати»,** an entry with the hint «Адрес, телефон и ИНН в шапке печатных документов», for a user with `workshop.edit`; without it, Settings has no such entry, and the page, `/settings/print-details`, says «У вас нет права изменять реквизиты для печати.» The page:
  - the field «Реквизиты», with the hint «Адрес, телефон, ИНН — так, как их печатать в шапке документов», and «Сохранить»;
  - over the limit: «Не больше 1 000 символов и 10 строк.», checked before anything is sent, with the blank lines around the text left out as the server leaves them out. Saving then moves the focus to the field. The server's own 400 `VALIDATION_FAILED` says the same;
  - it reads the print details each time it opens, never showing them as an earlier visit read them: a read that fails says «Не удалось загрузить реквизиты.», with «Повторить». Once the page shows them, nothing reads them again by itself, so that nothing moves under the form;
  - a saved change stays on the page, which says «Изменения сохранены.» until something is typed again. The session the page runs in takes the new details at once, for the printed documents;
  - a save that changes nothing still asks the server, sending the `version` alone: if the details changed meanwhile, even by the user's own save whose answer was lost, it gets the conflict;
  - a network error keeps the text, in the clients' words: «Нет связи с сервером: неизвестно, сохранилось ли. Нажмите «Сохранить» ещё раз, ничего не меняя, — копии не будет.» Sent again unchanged, a save whose first try went through meets the conflict, reads the details again, and counts as saved when they hold its change. A save that changed nothing never counts so: it can't have moved the version, so the conflict it meets is someone else's change. Any other conflict: «Реквизиты уже изменили. Загрузите их заново и повторите правку.», with «Загрузить заново», which starts the form over from the details as they are now;
  - the page is a form, so a scan there offers what it found rather than leave the page and what was typed.
- **Other cards:** the vehicle's card gains «История обслуживания» and «Новый заказ», and the client's card «Заказ-наряды» and «Новый заказ».
- **Scanning with a USB scanner:** a scanned `MS1:work_order:` label opens the card. On a form, or with a dialog open, a scan never drops what was typed: the banner offers the order with «Открыть» instead, as for [vehicles](vehicles.md).
- **Errors:**
  - **A network error** keeps the input, never says it saved, and says it can't tell whether the change was saved, with the clients' words and the button pressed: «Нет связи с сервером: неизвестно, сохранилось ли. Нажмите «Принять технику» ещё раз, ничего не меняя, — копии не будет.» Removing a line: «Нет связи с сервером: неизвестно, удалилась ли строка. Нажмите «Удалить» ещё раз.» Sent again unchanged, the input is a retry (see Concurrency, retries and audit), so nothing is saved twice (spec §15 case 11).
  - **A conflict:** «Заказ уже изменили. Загрузите его заново и повторите правку.», with «Загрузить заново». `TRANSITION_NOT_ALLOWED`: «Этот переход уже недоступен: заказ изменили. Загрузите его заново.»
  - **An order gone from the scope** (404 after an unassignment): «Заказ не найден или у вас больше нет к нему доступа.»
  - `WORK_ORDER_CLOSED` and `WORK_ORDER_CANCELLED`: «Заказ закрыт, изменить его нельзя.» and «Заказ отменён, изменить его нельзя.»
  - `VEHICLE_NOT_OF_CLIENT`: «Эта техника теперь у другого клиента. Выберите технику заново.»; on accepting a draft, «Эта техника теперь у другого клиента. Отмените черновик и оформите новый заказ.»
  - **Accepting a draft** whose client or vehicle was archived: «Клиента перенесли в архив. Верните его из архива, чтобы принять технику, или отмените черновик.» and «Технику перенесли в архив. Верните её из архива, чтобы принять технику, или отмените черновик.»
  - `RESPONSIBLE_REQUIRED`: «Назначьте ответственного, чтобы закрыть заказ.» `ITEM_UNPRICED`: «Сначала укажите цены всех строк: строки без цены отмечены «Цена не указана».» `ESTIMATE_EMPTY`: «В смете нет ни одной строки.»
  - `SERVICE_ARCHIVED` and `SERVICE_NOT_FOUND`: «Эту услугу перенесли в архив. Выберите другую.» and «Услуга не найдена. Выберите другую.»
  - `PERFORMER_NOT_ASSIGNED`: «Исполнитель строки должен быть назначен на заказ.» `ASSIGNEE_NOT_ALLOWED`: «Этого сотрудника нельзя назначить: у него нет доступа к заказам.» `TOO_MANY_ITEMS`: «В заказе не может быть больше 300 строк.»
  - `REASON_REQUIRED`, under «Причина»: «Укажите причину.» A missing `work_orders.prices`: «Нет права менять цены и давать скидки. Обратитесь к владельцу.»

## App

The mobile workspace (architecture §13, O1), for users with `work_orders.read`:
- **«Мои заказы»:** the open orders assigned to the user but drafts (`assigneeId=me`, `status=active`), newest first. Each row: «№ 125 · Honda CB500X · 1234 АВ 77», the status, and the due date, red when overdue. Empty: «Вам пока не назначено ни одного заказа.»
- **The card:** the number, status, type and dates, and the hold's reason; the client's name, and the phone with «Позвонить» when the card has one, or «Клиент скрыт: заказ из истории техники.»; the vehicle, with its VIN, registration and newest readings; the complaint, condition, diagnostics and result; the lines, read-only; the assignees, the comments and the status history.
- **Status:**
  - a button for each status in `nextStatuses` but `accepted`, closing and cancelling, which stay in the browser. The app skips a code it doesn't know. «Приостановить» asks for «Причина», with «Приостановить» and «Отмена».
  - Success shows only once the server confirms. A conflict reloads the card and says «Заказ уже изменили. Проверьте и повторите.»
  - **Refusals:** a 404, «Заказ не найден или больше не назначен вам.»; `WORK_ORDER_CLOSED` and `WORK_ORDER_CANCELLED`, as on the web; `TRANSITION_NOT_ALLOWED`, «Этот переход уже недоступен. Обновите заказ.»
  - A status change isn't queued. A network error says «Нет связи с сервером: неизвестно, сохранилось ли. Нажмите «В работу» ещё раз, ничего не меняя, — копии не будет.», and a second tap after a try that went through is answered with the order as it is.
- **Comments:** «Комментарий» and «Отправить», through the upload queue.
- **Readings:** «Внести показание» posts to the vehicle with the order's id, through the queue. The reading is dated the day it was entered, in the workshop's timezone, even when it is sent later.
  - The dialog checks the value against the newest readings before it queues, with the vehicles' words.
  - A lower value asks for «Причина»: «Это меньше предыдущего показания (12 345 км, 01.12.2026). Укажите причину.»
  - Without `readings.lower`, it says «Нет права вносить такое показание. Обратитесь к владельцу.», and queues nothing.
- **Photos,** with the files module: intake and before/after photos, downscaled on the phone (architecture §10), through the queue.
- **The upload queue** (architecture §13), built in its own issue before this workspace:
  - **Whose:** each item belongs to the user who made it, and is sent only under that user's session, since the server takes the author from the session and ties a key to the device alone. Another user signed in on the phone never sees it, nor sends it.
  - **Where:** in the app's private storage, encrypted with an Android Keystore key as the device credential is, and out of backups. It is the one thing that outlives a session (architecture §13).
  - **Order:** the items of one order go in the order made; those of other orders, and readings sent without an order, don't wait for them. Each carries the `Idempotency-Key` made with it, and shows «Ждёт отправки» until the server confirms it.
  - **Retried:** 5xx, 408 and 429 are failed tries, each followed by a wait that doubles from 30 seconds up to 5 hours, or the `Retry-After` when that is longer. So is the phone failing to open an item, which may pass. A try that reaches no server, as off the workshop's network, isn't a failed try: the item waits as if there were no network, and goes once the network is back.
  - **A stuck item:** after 10 failed tries it shows «Не удаётся отправить», with «Повторить» and «Удалить». The items of other orders go on; those of its order wait behind it, so that one order's changes keep their order.
  - **Refused:** any other 4xx marks the item «Не отправлено», with its reason and «Удалить», such as «Нет права вносить такое показание.», «Технику перенесли в архив.» or «Заказ не найден или больше не назначен вам.» Nothing sends it again, and the items behind it go on.
    - A reading refused with `WORK_ORDER_NOT_FOUND`, such as for an order closed meanwhile, also offers «Внести без заказа», which sends it to the vehicle alone under a new key.
  - **Paused:** 401 `UNAUTHENTICATED` and 403 `PASSWORD_CHANGE_REQUIRED` pause that user's items until they sign in again. 401 `DEVICE_NOT_PAIRED` is a revocation.
  - **Signing out** with items waiting says how many: «Ждут отправки: 3. Сохранить до вашего следующего входа на этом телефоне?», with «Сохранить и выйти», «Удалить и выйти» and «Отмена».
    - The count and «Удалить и выйти» are only of what will still be sent: waiting and stuck items. A refused item stays in the list until it is deleted, or waits its 7 days. An item on its way to the server as the user signs out is waited for, so that nothing deleted is sent afterwards.
    - «Удалить и выйти» asks again: «Удалить 1 неотправленную запись? Её не вернуть.» for exactly one, and otherwise a plural (`<plurals>` in `strings.xml`) whose every form says «Их не вернуть»: «Удалить 21 неотправленную запись? Их не вернуть.», «Удалить 3 неотправленные записи? Их не вернуть.» or «Удалить 5 неотправленных записей? Их не вернуть.», with «Удалить» and «Отмена».
    - Kept items go once the same user signs in on this phone again. Those still unsent 7 days after the sign-out are deleted, and that user's next sign-in says «Неотправленные записи удалены: прошло больше 7 дней.»
  - **A revocation** drops every user's items with the rest of the server's data, and the app's message about it adds how many: «Неотправленные записи удалены: 3.»
  - **«Отключить от сервера»** with items waiting asks first: its confirmation says instead «На телефоне есть неотправленные записи: 3, в том числе других сотрудников. Отключить телефон и удалить их?», and its button becomes «Отключить и удалить». The words «в том числе других сотрудников» show only when there are such items.
- **Scanning:** a `MS1:work_order:` tag opens the card; one the user can't see says «Заказ не найден или не назначен вам.» A VIN label opens the vehicle as now, and the vehicle lists its open orders that the user can see.
- **Not in R1:** creating orders, accepting drafts, editing fields or lines, assigning, approving, closing, cancelling and printing, which stay in the browser. Product scanning onto lines comes in R2.

## Acceptance criteria

1. **Intake:** Given an active client with an active vehicle whose newest mileage is 12,000 km, when a user with `work_orders.create` and `readings.create` creates an `accepted` repair order with a complaint and 12,345 km, then it gets the next number and `accepted_at`; the status history has `null → accepted` by them; the vehicle's history has 12,345 km with the order as its source; and `audit_log` has an entry without the complaint's text.
2. **Numbers:** Given the last order is № 41, when two orders are created, then they are № 42 and № 43. When a create is refused, such as by the client–vehicle check, the next is still № 44. The database refuses a second № 42 in the workshop.
3. **Another client's vehicle (spec §15 case 3):** Given a vehicle of client A, when an order is created for client B with it, then the answer is 422 `VEHICLE_NOT_OF_CLIENT`, and no order, number or reading is saved.
4. **Accepting a draft:** Given a draft for client A's vehicle, when the receptionist accepts it, then it is `accepted`, with `accepted_at`, and its history has `draft → accepted`. Given another draft whose vehicle has moved to client B, accepting it answers 422 `VEHICLE_NOT_OF_CLIENT`, and it stays a draft. A mechanic assigned to a draft gets no «Принять технику», and the request gets 403 `FORBIDDEN`.
5. **A reading out of order at intake:** Given a vehicle whose newest mileage is 12,345 km, when a user without `readings.lower` creates an order with 12,000 km, then the answer is 403 `FORBIDDEN`, and no order, number or reading is saved; the form offers «Сохранить без показания», which saves the order alone. With `readings.lower` and no reason, the answer is 422 `REASON_REQUIRED`; with a reason, the order and the reading are saved.
6. **The vehicle changes hands:** Given a closed order for client A's vehicle, when the vehicle moves to client B, then the order still shows A, the vehicle's history still lists it, and B's card doesn't.
7. **Archive (spec §15 case 6):** Given an archived client or vehicle, a new order gets 422 `CLIENT_ARCHIVED` or `VEHICLE_ARCHIVED`. Given a client archived with an open order and a closed one, both stay on its card, and the open one still moves on and closes.
8. **A retried create (spec §15 case 5):** Given a create whose answer was lost, when it is sent again with the same `Idempotency-Key`, then one order exists, with one number and one reading, and the answer is that order; `operations` holds its id only. Until the server answers, the form keeps «Сохранить черновик» disabled, since «Принять технику» was pressed.
9. **Transitions:** Given an `accepted` order, when it goes to `in_progress`, `quality_check` and `ready`, then each move is saved with a history entry: the old and new status, the author and the time. When a `draft` is moved to `in_progress`, an `in_progress` order to `ready` (decision 6) or to `accepted` (decision 11), the answer is 422 `TRANSITION_NOT_ALLOWED`, and nothing changes.
10. **Next statuses by preset:** Given an `in_progress` order, its mechanic gets `diagnostics`, `awaiting_approval`, `awaiting_parts`, `quality_check` and `on_hold`. Given a `ready` order with no responsible person, the receptionist gets the four work stages, `on_hold`, `closed` and `cancelled`, and closing it gets 422 `RESPONSIBLE_REQUIRED`. Finance gets none. An order on hold from `awaiting_parts` lists `awaiting_parts` once, shown as «Возобновить».
11. **On hold:** Given an `awaiting_parts` order, putting it on hold without a reason gets 422 `REASON_REQUIRED`. With one, it is saved with the reason, the card shows it, and «Возобновить» returns the order to `awaiting_parts`.
12. **Retried status changes:** Given an order at version 7, moved to `in_progress` by a request whose answer was lost, when the same request is sent again with version 7, then the answer is the order as it is, at version 8, not a conflict. Cancelling an order already cancelled answers with it too, whatever version it sends. Editing that order gets 422 `WORK_ORDER_CANCELLED`, with its current version or an older one.
13. **Amounts and limits:** Given lines of 333.33 ₽ × 1 with 10% off, 1,500.00 ₽ × 1.5 h, and 0.01 ₽ × 0.5, then their amounts are 300.00 ₽, 2,250.00 ₽ and 0.01 ₽, the discount is 33.33 ₽, and the total is 2,550.01 ₽. No request can set an amount or a total. A quantity above 1,000 units, or a price above 99 999 999,99 ₽, gets 400 `VALIDATION_FAILED`.
14. **Snapshot:** Given a service «Замена масла» at 1,500.00 ₽, when a line is added from it, and the service is then renamed and repriced at 1,800.00 ₽, then the line keeps «Замена масла» and 1,500.00 ₽.
15. **Prices (decision 3):** Given a mechanic assigned to an order:
    - when they add «Замена масла» from the price list, then the line takes its list price; another price, or a discount, gets 403 `FORBIDDEN`;
    - a material line they add has no price: it shows «Цена не указана», counts in no total, and recording an estimate or closing gets 422 `ITEM_UNPRICED` until the receptionist prices it;
    - a line from a service priced 0 has no price either, unless the receptionist sends one, 0 included.
16. **Refused lines:** Given an order whose only performer is A, a labor line naming B gets 422 `PERFORMER_NOT_ASSIGNED`. A 301st line gets 422 `TOO_MANY_ITEMS`, a line from an archived service 422 `SERVICE_ARCHIVED`, and one from a service that doesn't exist, or another workshop's, 422 `SERVICE_NOT_FOUND`. Recording a decision on an order without lines gets 422 `ESTIMATE_EMPTY`.
17. **Lines after a lost answer (spec §15 case 5):**
    - Given a line add sent with version 5 whose answer was lost, when it is sent again with its key and version 5, then the order holds the line once, and the answer is the card, at version 6.
    - Given a line change sent with version 6 whose answer was lost, when it is sent again unchanged, then the server answers 409 `CONFLICT`, and the web reads the card again, finds the change and shows it saved.
    - A removal sent again gets 404 `NOT_FOUND`, and the web shows the line removed.
18. **Estimates:** Given an order totalling 10,000.00 ₽, when the receptionist records «Согласовано» by phone, then version 1 holds 10,000.00 ₽, the lines, the method, the author and the time. When a 1,500.00 ₽ line is then added, the card shows the approved 10,000.00 ₽, the total 11,500.00 ₽, the new line as «не согласовано», and «Сверх согласованного: +1 500,00 ₽». A second approval is version 2, with 11,500.00 ₽; version 1 is unchanged, and the database refuses to change it. Had version 2 been declined, the card would show both decisions, and the marks would follow version 1.
19. **Approvals and versions:** Given a user who read an order at version 5, when someone adds a line and the user then records a decision with version 5, then they get 409 `CONFLICT`, and no version is recorded. After «Загрузить заново» the dialog shows the new estimate and records nothing until pressed again. Two decisions recorded at once with one version both land, as two versions.
20. **Assignments:**
    - Given an order at version 5, a request with a responsible person and three performers sets them, at version 6, and a second request replaces them. The first request sent again with version 5 answers with the order as it is.
    - A replace that keeps a performer keeps their `assigned_by` and `assigned_at`.
    - More than 10 performer ids, duplicates included, get 400 `VALIDATION_FAILED`, and the database never holds two responsible persons for one order.
    - A user without `work_orders.read` gets 422 `ASSIGNEE_NOT_ALLOWED`; one assigned earlier who has lost it since stays when a request keeps them.
21. **Scope (decisions 5 and 15):** Given a mechanic assigned as a performer, «Мои заказы» lists the order.
    - An order they aren't assigned to is in neither their list nor their scans. Its card, an edit, a line, a status change, an approval and a comment naming it all get 404 `NOT_FOUND`, and a reading naming it 422 `WORK_ORDER_NOT_FOUND`.
    - The exception is a closed order of a vehicle with an open order assigned to them: they read it with `client` null, and a search by that client's phone or name doesn't find it.
    - A user with `work_orders.create` but not `work_orders.read_all` sees the orders they created, assigned or not.
22. **Closing:** Given a `ready` order with a responsible person, when it is closed, then it is `closed`, with `closed_at`, its total fixed and a history entry. Adding a line then gets 422 `WORK_ORDER_CLOSED`, the database refuses any change to the order, and no payment exists. Without a responsible person, closing gets 422 `RESPONSIBLE_REQUIRED`; from `in_progress`, 422 `TRANSITION_NOT_ALLOWED`. An order with no lines closes, at 0.
23. **A retried close (spec §15 case 5):** Given a close whose answer was lost, when it is sent again with its key, then the order is closed once, with one history entry. A close under a new key then gets 422 `WORK_ORDER_CLOSED`.
24. **Cancelling (decision 8):** Given a mechanic, cancelling gets 403 `FORBIDDEN`. Given the receptionist, cancelling without a reason gets 422 `REASON_REQUIRED`; with one, the order is `cancelled`, keeps its number and lines, leaves the open list, and isn't in its vehicle's history.
25. **Comments:** Given a closed order and a cancelled one, a comment on each is saved, and neither order's `version` changes. A comment sent twice with one key, as the app's queue may, is saved once.
26. **Readings with an order:** Given an open order of a vehicle, a reading sent with its `workOrderId` has the order as its source, and shows with it. The id of a closed order, of another vehicle's order, or of one outside the caller's scope gets 422 `WORK_ORDER_NOT_FOUND`.
27. **Search and paging:** Given order № 125, for a client with the phone +7 926 125-45-67:
    - «125» lists № 125 first, then the client's other orders, which the phone finds; the second page doesn't list № 125 again;
    - «926125» finds the client's orders, the vehicle's VIN finds its orders, and an archived client's orders are found;
    - given 120 orders read 50 at a time, three pages hold each once, newest first.
28. **Service history:** Given a vehicle with a closed, a cancelled and an open order, its «История обслуживания» lists only the closed one, with the mileage entered with it, and the client's card lists all three, with their statuses.
29. **Finance (spec §15 case 1):** Given the payments module, when a user without its read permission reads a work order or the list, then the response has no paid amount, debt or payments, and the UI shows none. Until then, no work-order response carries a finance or cost field.
30. **Conflict:** Given two users who read an order at version 5, when one adds a line and the other then changes the complaint with version 5, then the second gets 409 `CONFLICT`, and the line stays.
31. **Network error (spec §15 case 11):** Given the server is unreachable when the create form, a line, a status change or closing is saved, then the input stays, nothing shows as saved, and the message says it can't tell whether the change was saved. Pressed again unchanged, it is saved once. In the app, a comment shows «Ждёт отправки» until the server confirms it.
32. **Another workshop (spec §15 case 2):** Given an order of another workshop, when any route names it, then the answer is 404 `NOT_FOUND`, and it is in no list, scan or history. A create naming another workshop's client or vehicle gets 422 `CLIENT_NOT_FOUND` or `VEHICLE_NOT_FOUND`; the composite foreign keys would refuse it anyway.
33. **Scanning:** Given an order, when `MS1:WORK_ORDER:<id>` is scanned in any letter case, its id included, by a user who can see it, then `scan/resolve` returns it, and the app opens its card.
34. **Permissions:** the permission matrix covers every route and preset. Every work-order route requires `work_orders.read`, a set holding only `work_orders.read_all` reads every order, the change log needs `audit.read`, which the receptionist holds (decision 13), and the print details `workshop.edit`.
35. **Printing:** Given the print details «ул. Примерная, 1, +7 900 000-00-00» and an order accepted on 02.01.2027 and closed on 05.01.2027:
    - its «Заказ-наряд» carries them under the workshop's name, then «Заказ-наряд № 125 от 02.01.2027», the client, the vehicle with its readings, the complaint under its type's label, the lines as «Предварительная стоимость» until the closing, the signature lines and the QR label. A draft's carries its creation date, and a cancelled order's «Отменён»;
    - its certificate carries «Акт выполненных работ от 05.01.2027 по заказ-наряду № 125 от 02.01.2027», the client, the vehicle, the lines, the sums and the result, without the menu;
    - its tag prints the number, the vehicle and a QR code that scans back to the order, and no client data.
36. **The upload queue:** Given mechanic A, who queued a comment with no network and signed out keeping it:
    - when B signs in on the phone, then the comment is neither shown nor sent; when A signs in again, it is sent, and saved as A's;
    - a queued reading refused with 403 `FORBIDDEN` shows «Не отправлено», with its reason and «Удалить», and is never sent again;
    - revoking the phone drops the queue, and the app says how many items it dropped.
37. **An edit that changes nothing:** Given an order at version 5, when an edit sends its complaint as it is, with version 5, then the answer is the order at version 5, with no audit entry. With version 4, it gets 409 `CONFLICT`.
38. **On hold, then on:** Given an order on hold from `awaiting_parts`, «В работу» moves it to `in_progress`. Given another, cancelling it clears `held_from`.
39. **A deactivated responsible person:** Given a `ready` order whose responsible person has been deactivated, then the card marks them «учётная запись отключена», they aren't among the assignees offered, and the order still closes.
40. **Overdue:** Given `due_on` yesterday in the workshop's timezone, an `in_progress` order is `overdue`, and a `ready` one, or one on hold from `ready`, isn't. One due today isn't either.
41. **The change log:** Given a line removed from an order, the change log shows «Удалена строка» with the line's name, quantity, price and amount. A changed complaint shows «Изменены поля» with «изменено» under its label, and no text.
42. **The condition at intake (decision 14):** Given an accepted order, an edit of its condition gets 400 `VALIDATION_FAILED`, the text stays, and a comment records the remark. A draft's condition can be changed.
43. **Order of checks:** Given a closed order, an edit with an old version gets 422 `WORK_ORDER_CLOSED`, not a conflict. Given an open order, a price from a user without `work_orders.prices` with an old version gets 403 `FORBIDDEN`. Given a mechanic whose line add's answer was lost, and who is unassigned before the retry, the retry gets 404 `NOT_FOUND`, and the order holds the line once; a retried comment of theirs answers with the comment.
44. **Keys across orders:** Given a key that added a line to one order, when it is sent with another order's path, then the answer is 422 `IDEMPOTENCY_KEY_REUSED`, and nothing changes.
45. **Drafts:** A create of a draft with readings gets 400 `VALIDATION_FAILED`. The app's «Мои заказы» lists no drafts, and the app offers no «Принять технику».
46. **Print details:** Given the owner, when they save the print details, then the session's `workshop.printDetails` has them, and `audit_log` has `workshop.updated` without the text. A save that changes nothing answers as it is. 1,001 characters, or 11 lines, get 400 `VALIDATION_FAILED`, shown as «Не больше 1 000 символов и 10 строк.» Without `workshop.edit`, both routes answer 403 `FORBIDDEN`.
47. **The queue's retries:**
    - A comment that gets 503 stays «Ждёт отправки», and is sent once the server answers.
    - After 10 failed tries an item shows «Не удаётся отправить», with «Повторить» and «Удалить»; another order's items go on, and its own order's wait behind it.
    - Off the workshop's network, 20 tries that reach no server leave an item «Ждёт отправки», with none of its 10 tries used.
    - A reading refused with `WORK_ORDER_NOT_FOUND` for an order closed meanwhile offers «Внести без заказа», which saves it to the vehicle alone.
48. **The queue's storage:** Given items kept at a sign-out, when 8 days pass before that user signs in again, then the items are gone, and the sign-in says so. «Отключить от сервера» with items waiting asks first, and counts other users' items.

## Later

- Tire service's own form: operations per wheel and axle, the tire size and type, and the link to inventory (spec §9.7, P1).
- Tuning's configuration and installed components, recorded on the vehicle (spec §9.7, P1).
- Maintenance templates and intervals, next-service recommendations (spec §9.6, P1; §16 puts templates in R4) and reminders (P2).
- Products and stock on material lines, the write-off to a work order, and cost fields (R2).
- Payments on the card and the list (the next module), and the dashboard's counts (spec §9.15).
- Appointments that become work orders (spec §9.13).
- Done flags on lines, standard labor hours and actual time (spec §9.5, P2), and mechanics' time and pay (spec §19 Q13).
- Editing fields and lines in the app, and product scanning onto lines (R2).
- Signatures on a phone (spec §19 Q10), and notifications to clients (Q11).
- A setting for the first number (decision 1), and a link from rework to the order it corrects.
- The print details each order was printed with, if a reprint must show the old ones (decision 9).

## Decisions for the owner

Each changes data or a flow. The owner took every recommended default on 2027-01-02, and the rules above follow them.

1. **The number format.**
   - **Options:** (a) one sequence per workshop, from 1, shown as «№ 125»; (b) a sequence that restarts each year, «2027-15»; (c) a prefix and padding, «ЗН-000125».
   - **Decided, as recommended:** (a). It never repeats, a search needs no year, and the printed documents carry the date anyway. A workshop moving from paper may want to start at, say, 1001: a setting for the first number can come when one asks.
   - (b) and (c) change `number`'s type and uniqueness, the scan's title and the search by digits, so they must be chosen before the contracts PR.
2. **An approved estimate before work.**
   - **Options:** (a) not required: the card warns when the total exceeds the newest approved estimate, or none was recorded; (b) required before `awaiting_parts` and `in_progress`; (c) required above an amount the owner sets.
   - **Decided, as recommended:** (a). Maintenance and tire service at list prices are agreed at intake, and a record for each adds a step to every order. The warning, the versions and the approved amount on the print keep the estimate and the total apart (spec §1.1).
   - Under (a), an order may close with no recorded decision, so with no stored proposed estimate: the printed «Заказ-наряд» is then its only record.
3. **Mechanics, lines and prices.**
   - **Options:**
     - (a) mechanics set prices and discounts on any line, as the receptionist does;
     - (b) the strict form: without `work_orders.prices`, a user adds a price-list line only at its list price, gives no discount, and adds their own lines (free-text labor, materials) without a price. A holder of `work_orders.prices` prices those before the estimate or the closing, which refuse unpriced lines (`ITEM_UNPRICED`);
     - (c) mechanics add no lines, and report the work in comments;
     - (d) as (b), and mechanics see no money at all;
     - (e) the loose form: mechanics price the free-text lines they add, and only a price other than the list's, and discounts, need `work_orders.prices`;
     - (f) as (b), and once a line has a price, changing its quantity, renaming it and removing it need `work_orders.prices` too.
   - **Decided, as recommended:** (b). Spec §2 gives the mechanic labor and materials, and the receptionist quotes the money.
     - Hand-typed prices and discounts are where money leaks most. Under (e), a mechanic can remove «Замена масла» at 1,500 ₽ and add a free-text line for the same work at 500 ₽; under (b), that line has no price until the receptionist sets one.
     - But (b) still lets a user without `work_orders.prices` change a priced line's quantity (1,500 ₽ × 0.333 h is 499.50 ₽), rename a priced free-text line, and remove any line. Only the change log records it.
     - If that is too loose, (f) closes those paths. Its cost: the receptionist enters the hours a mechanic actually spent, and every change a mechanic finds waits for them.
     - (d) makes every money field of the contract nullable, so it must be chosen before the contracts PR.
4. **Material lines in R1, without stock.**
   - **Options:** (a) free-text material lines (name, quantity, unit, and a price from a holder of `work_orders.prices`), with no stock, which R2 links to products; (b) labor lines only until R2.
   - **Decided, as recommended:** (a). A bill without its parts is incomplete: spec §21 wants materials recorded, and scenario A ends with payment or debt for the whole job.
5. **Which work orders mechanics see.**
   - **Options:** (a) those assigned to them or created by them, plus, to read and comment on, the closed orders of the vehicles of their open ones; (b) all of them.
   - **Decided, as recommended:** (a). Spec §2 gives the mechanic their assigned orders, and the clients spec keeps the client list from them, while an order shows its client's name and phone. The exception shows them the history of the vehicle in front of them; decision 15 says what it shows of the client.
6. **The quality check.**
   - **Options:** (a) required before `ready`; (b) optional: a work stage may go straight to `ready`.
   - **Decided, as recommended:** (a), as WO-013 asks. It costs one tap and records who checked the work, including the reassembly after diagnostics when the client declines the repair.
   - **Who may pass it:** (i) anyone with `work_orders.status`, the mechanic who did the work included; (ii) someone other than the order's performers. Decided, as recommended: (i). In a workshop of 2–5 the mechanic is often alone with the job, and the history records who passed the check; (ii) would need a second person at every handover.
7. **Reopening a closed order.**
   - **Options:** (a) never; (b) with a `work_orders.reopen` of the owner's, with a reason, back to `ready`, in the history.
   - **Decided, as recommended:** (a). A closed order is a document the client signed, with payments against its total: reopening would let it change under them. Rework is a new order, and money is corrected by a refund. (b) would need the trigger on closed orders to allow it.
8. **Who may cancel.**
   - **Options:** (a) a permission of its own, `work_orders.cancel`, for the owner and the receptionist; (b) anyone who may change statuses; (c) the owner alone.
   - **Decided, as recommended:** (a): cancelling ends an order, which a mechanic doesn't decide. A reason is always required.
9. **What the printed documents carry.**
   - **Options:** (a) the workshop's name and a free-text block of details the owner types in «Настройки» → «Реквизиты для печати» (address, phone, legal details), as they are when printed, with signature lines and no legal terms; (b) templates the owner edits; (c) country-specific forms (spec §19 Q9).
   - **Decided, as recommended:** (a): one column, `workshops.print_details`, and one owner-only route, which serve until Q9 is answered. A reprint of an old order shows today's details; keeping each order's would need a copy per order, which can come if a workshop asks.
10. **Signing estimates and certificates (spec §19 Q10).**
    - **Options:** (a) on paper: the printed work order and certificate have signature lines, and approvals record their method; (b) a signature drawn on a phone or tablet, kept with the approval.
    - **Decided, as recommended:** (a) for R1. (b) adds a method and a file to approvals, which their schema allows later.
11. **Going back to `accepted`.**
    - **Options:** (a) never, but «Возобновить» of an order put on hold from it; (b) from any work stage, as «Вернуть в очередь».
    - **Decided, as recommended:** (a). `accepted` means the vehicle was taken in, and on hold covers both the undo of a mis-tap and an order that waits its turn again. (b) adds a button to every work stage, and a second meaning to «Принят».
12. **The receptionist's prices.**
    - **Options:** (a) no cap: the receptionist preset holds `work_orders.prices`, for any price and discounts up to 100 %; (b) a cap on discounts, such as 20 %, above which the owner must price.
    - **Decided, as recommended:** (a). [Services](services.md) leaves the price list to the owner, but quoting each order is the receptionist's job (spec §2). A workshop that wants a limit gives staff a set of its own without `work_orders.prices` ([users](users.md) decision 1); (b) adds a setting and a new refusal.
13. **Who sees an order's «Журнал изменений».**
    - **Options:** (a) the receptionist preset holds `audit.read`, as the owner's does; (b) the owner alone, as spec §2 says; (c) a narrower `work_orders.changes`, for this log alone.
    - **Decided, as recommended:** (a). The receptionist runs the orders, and WO-008 wants their changes visible; the change log holds no personal data. But `audit.read` may later open other modules' logs too: if the owner wants those kept to themselves, (c) is the way.
14. **The condition at intake.**
    - **Options:** (a) fixed once the order is accepted: a later remark is a comment, and a draft's can still change; (b) editable while the order is open, with the old and new text kept in the audit, since it describes the vehicle, not the client.
    - **Decided, as recommended:** (a). The condition at intake protects the workshop in a dispute (spec §1.1) only if nobody can rewrite it afterwards, and the audit log keeps only «изменено» for text fields.
15. **The client on orders seen only as the vehicle's history.**
    - **Options:** (a) hidden: `client` is null, and the search by the client leaves those orders out; (b) the name shown, without the phone.
    - **Decided, as recommended:** (a). The client of an old order may be a previous owner, whom a mechanic has no need to know. Either way the card's `client` is nullable from the contracts PR on, so the choice changes nothing in the contract; but it is best settled before the web and the app show it.
16. **The label sheet.**
    - **Options:** (a) A4 sheets of 3 × 8 stickers, 70 × 37 mm each, with «Начать с ячейки»; (b) another sheet the workshop already buys; (c) a dedicated label printer (architecture O7).
    - **Decided, as recommended:** (a), a common sheet that architecture O7's A4 default fits. Another size changes only the print view.
