# Technical requirements

Spec §7, §8 and §11–§15, from Part II (original: [`source/motoservice-prd-technical-spec-v1.md`](source/motoservice-prd-technical-spec-v1.md)). Part II's §9 is in [modules/](modules/README.md), and its §10 in [data-model.md](data-model.md).

## Part II. Technical specification

## 7. Platform requirements

- A responsive web app for current Chrome/Edge on Windows and Chrome on Android.

  > **This edition:** a native Android app on the workshop LAN replaces Android via a browser, see [architecture](../architecture.md) §17.

- Russian UI; the default currency is RUB.
- Access over the internet; offline mode is not part of the first release.

  > **This edition:** HTTPS on the LAN with a workshop-local CA; no internet exposure, see [architecture](../architecture.md) §17.

- It can later be installed as a PWA.
- Dates in the DB are `timestamptz` (UTC); they are displayed in the workshop's timezone.

  > **This edition:** INTEGER epoch milliseconds, UTC, set by the server, see [architecture](../architecture.md) §17.

- Money fields are `numeric/decimal`, not `float`.

  > **This edition:** INTEGER minor units, see [architecture](../architecture.md) §17.

- Files are stored separately from the DB, in private object storage.

  > **This edition:** attachments on the server, served only through the authenticated API, see [architecture](../architecture.md) §17.

## 8. Proposed architecture

| Layer | Proposed technology |
|---|---|
| Frontend | React + TypeScript + Vite |
| UI | A component design system, dark theme |
| Backend/Auth | Supabase Auth + server functions/RPC |
| Database | PostgreSQL |
| Data access | RLS, constraints, transactions |
| Files | Supabase Storage or equivalent private storage |
| Hosting | Vercel or compatible hosting |
| Repository | Git, migrations, CI |

This is a proposal, not a fixed requirement. Before choosing the production infrastructure, check the region where the database, files and backups are stored, the contract terms, the applicable law, and whether the services are available from the country of operation. If the chosen stack doesn't provide the required jurisdiction, the infrastructure should be replaced before real data is loaded.

> **This edition:** a server on the workshop's Linux machine replaces Vercel hosting; local accounts replace Supabase Auth, SQLite replaces PostgreSQL + RLS, and attachments on the server replace Supabase Storage. Data stays on the workshop's server, see [architecture](../architecture.md) §17.

Architectural principles:
- the secret `service_role` key never reaches the browser;
- RLS is enabled on all business tables;

  > **This edition:** no RLS: permissions are enforced in the server, plus DB constraints and triggers, see [architecture](../architecture.md) §17.

- critical operations are carried out by server functions/RPC in a transaction;
- the DB schema changes only through migrations;
- separate development/staging/production environments;

  > **This edition:** development, the canary channel and the stable channel, see [architecture](../architecture.md) §17.

- all business records belong to a `workshop_id`;
- totals and stock balances are calculated on the server side;
- important actions are written to the audit log.

## 11. Server operations/API

Critical operations run transactionally, through RPC/server functions.

| Operation | Required behavior |
|---|---|
| `create_work_order` | Check the membership, the client and the vehicle; issue a number; create the work order |
| `change_work_order_status` | Check that the transition is allowed; write the history |
| `approve_estimate` | Save the version of the amount and the decision |
| `close_work_order` | Check the required fields; record the final total; update the history |
| `post_stock_receipt` | Create the receipt document and the movements |
| `post_sale` | Check the stock balance; post the sale; write off the products |
| `return_sale` | Create the return, the reverse movement and the financial correction |
| `register_payment` | Check the document and the amount; create the payment |
| `create_storage_contract` | Check the location and overlapping periods |
| `complete_storage_return` | Record the condition and the handover; close the storage |

Resending a request must not lead to double posting. Use an idempotency key/unique operation ID, and unique constraints on the source documents of movements.

## 12. Security and personal data

- RLS is enabled on all tables with business data.

  > **This edition:** no RLS: permissions are enforced in the server, plus DB constraints and triggers, see [architecture](../architecture.md) §17.

- A user sees only the workshops they are a member of.
- A `workshop_id` sent from the client side is not trusted without a membership check.
- Finance, cost, audit and user management have separate permissions.
- Storage policies check access to the linked entity.

  > **This edition:** attachments on the server, served only through the authenticated API, see [architecture](../architecture.md) §17.

- Secrets and `service_role` are not included in the client bundle.
- HTTPS is mandatory.

  > **This edition:** HTTPS on the LAN with a workshop-local CA; no internet exposure, see [architecture](../architecture.md) §17.

- The audit log records the creation and change of clients and vehicles, work orders, statuses, estimates, sales, returns, movements, payments, permissions and files.
- Full personal data should not be duplicated in the audit log without need.
- Before launch, determine the workshop's country, the jurisdiction where the database, files and backups are stored, the legal basis for processing, the retention periods and the deletion procedure. A separate legal review of the applicable rules is needed.

  > **This edition:** data stays on the workshop's server; personal-data rules still apply to the workshop as data operator, including where backups go, see [architecture](../architecture.md) §17.

## 13. Non-functional requirements

| Category | Requirement |
|---|---|
| Performance | Target for the main screens: up to 2 seconds on a normal network and under typical load |
| Search | Clients, phone numbers, VIN/frame number, work order number, SKU |
| Responsive layout | The main scenarios are available at a width of about 360 px |
| Reliability | Success is shown only after the backend confirms |
| Integrity | Documents/movements are posted transactionally |
| Recovery | Backups and a tested restore |
| Accessibility | Readable contrast, touch-friendly controls, zoom |
| Localization | Russian; currency and timezone are configurable |
| Scalability | Indexes, pagination, filtering |
| Observability | Error logs without secrets or excessive personal data |
| Compatibility | Current Chrome/Edge on Windows and Chrome on Android |

> **This edition:** a native Android app on the workshop LAN replaces Android via a browser, see [architecture](../architecture.md) §17.

The 2-second target is not an SLA that holds whatever the network and infrastructure.

## 14. Backups and operations

- Automatic backups of the database and files.
- The frequency depends on the acceptable data loss and the provider's capabilities.

  > **This edition:** built-in scheduled and pre-migration backups, a second destination and a restore screen replace provider backups, see [architecture](../architecture.md) §17.

- Restore is tested in a separate test environment before the production launch.
- Separate dev/staging/production.

  > **This edition:** development, the canary channel and the stable channel, see [architecture](../architecture.md) §17.

- DB migrations are versioned and checked before they are applied.
- A person responsible for restores must be appointed.
- Network errors, upload errors and document-posting errors are shown clearly.

## 15. Testing and critical checks

Unit, integration, RLS, E2E, responsive-layout and restore tests are mandatory.

> **This edition:** permission-matrix and route-declaration tests replace the RLS tests, see [architecture](../architecture.md) §17.

Critical cases:
1. A staff member without the finance permission cannot read finance data through the UI or the API.
2. A user cannot read another workshop's data.
3. A work order cannot be created with someone else's vehicle.
4. Insufficient stock blocks the standard posting of a sale.
5. A repeated request does not create a double write-off or payment.
6. Archiving a client does not delete the work order history.
7. One vehicle unit cannot be sold twice.
8. A storage location's capacity cannot be exceeded on overlapping dates.
9. A return creates correcting operations without erasing the sale.
10. A private file cannot be reached through a guessable URL.
11. A network error is not shown as a successful save.
12. A backup restores and passes an integrity check.
