# 10. Data model

Spec §10 (original: [`source/motoservice-prd-technical-spec-v1.md`](source/motoservice-prd-technical-spec-v1.md)).

A logical schema; the exact types and constraints are fixed by PostgreSQL migrations.

> **This edition:** SQLite instead of PostgreSQL, see [architecture](../architecture.md) §17.

| Table | Purpose and main fields |
|---|---|
| `workshops` | Workshops: `id`, `name`, `timezone`, `currency` |
| `profiles` | User: `id`, `display_name`, `is_active` |
| `workshop_members` | Membership: `workshop_id`, `user_id`, `is_active` |
| `roles`, `permissions` | Roles and the permission catalog |
| `role_permissions`, `member_roles` | Permission assignment |
| `clients` | `workshop_id`, type, name/organization name, contacts, notes |
| `vehicles` | `workshop_id`, `client_id`, category, make, model, year, VIN/frame number, status |
| `vehicle_readings` | `vehicle_id`, reading type, value, unit, date, author |
| `work_orders` | number, client, vehicle, type, status, dates, final total |
| `work_order_items` | work order, service, snapshot of the name/price, qty, discount |
| `services` | price list of services |
| `work_order_assignments` | work order, staff member, assignment type |
| `work_order_status_history` | old/new status, author, date, comment |
| `work_order_approvals` | estimate version, amount, decision, approval method and date |
| `products` | SKU, name, unit, purchase/retail price |
| `stock_locations` | stock locations for products |
| `stock_movements` | product, location, movement type, qty, cost, source document |
| `sales`, `sale_items` | sale documents and product lines |
| `vehicle_stock` | vehicle units for sale, purchase/selling price, status |
| `vehicle_sales` | sale of a unit, buyer, price, date |
| `appointments` | client, vehicle, time, status, staff member |
| `storage_contracts` | client, vehicle, dates, location, rate, amount, status |
| `storage_locations` | storage locations/slots and capacity |
| `storage_events` | intake, handover, transfer, condition |
| `payments` | document, amount, direction, method, date |
| `expenses` | category, amount, date, description |
| `attachments` | entity type, ID, storage path, MIME, size |
| `audit_log` | actor, action, entity, before/after, date |

## 10.1. Relationships

- Client 1:N vehicles.
- Client 1:N work orders.
- Vehicle 1:N work orders and readings.
- Work order 1:N labor lines, assignments, status history, approvals and payments.
- Product 1:N stock movements.
- Sale 1:N sale lines.
- Vehicle 1:N storage records.
- Client 1:N calendar appointments.

## 10.2. Integrity

- All business tables contain `workshop_id`.
- Links between entities of different workshops are forbidden by constraints/server-side checks.
- The work order number is unique within the workshop.
- The SKU is unique within the workshop, when filled in.
- A matching VIN/frame number triggers a warning.
- A posted document is not deleted.
- Totals are recalculated by the server.
- Historical names/prices in documents are kept as snapshot values.
- Archiving a client/vehicle does not break historical documents.
