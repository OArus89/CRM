# Product specification

Spec front matter, §0 and Part I, §1–§6 (original: [`source/motoservice-prd-technical-spec-v1.md`](source/motoservice-prd-technical-spec-v1.md)).

**MotoService CRM: product specification and technical specification**

- **Version:** 1.0
- **Status:** draft for approval
- **Date:** 2026-12-28
- **Workshop:** 2–5 staff
- **Language:** Russian
- **Default currency:** RUB
- **Platforms:** Windows and Android
- **Style:** dark and sporty, graphite/black with red accents

## 0. Starting conditions

MotoService CRM is a cloud system for managing a small workshop that works on motorcycles and powersports vehicles. The product covers all seven business lines: **repair; maintenance and servicing; parts sales; vehicle sales; seasonal storage; tuning and modification; tire service.**

> **This edition:** the server runs on the workshop's Linux machine, and data stays on the workshop's server, see [architecture](../architecture.md) §17.

The system is designed for a team of 2–5 people. One staff member can combine several functions, so access rights are set by permissions, not by fixed job titles. The first installation serves one workshop, but business tables get `workshop_id` from the start, so that the product can be extended later without rewriting the model.

**Scope:** all seven business lines are part of the model and the navigation. The first working core is clients, vehicles, work orders, repair/maintenance/tuning/tire service, history and basic payments. Inventory and parts sales come in the next release; vehicle sales and seasonal storage at the next stage. This is a phased launch, not the removal of business lines from the product.

### Terms

| Term | Meaning |
|---|---|
| Client | An individual or an organization |
| Vehicle | A motorcycle, scooter/moped, ATV, snowmobile, etc. |
| Work order | The document and job card of a service for a specific vehicle |
| Labor line | A service or operation line with a quantity, a price and a performer |
| Product | A part, tire, consumable or other item for sale |
| Stock movement | A receipt, write-off, return or correction |
| Storage | A period during which a client's vehicle is kept on the workshop's premises |

## Part I. Product specification (PRD)

## 1. Vision and value

The CRM should become the workshop's single workspace. The owner sees the workload, open work orders, overdue items, sales and payments; a staff member sees their own tasks and the current state of a work order; each vehicle gets a single digital service history.

The key differentiator is **the digital history of every vehicle**. Repair, maintenance, tuning, tire service, sold parts, storage and recommendations are linked to the vehicle's card where applicable.

### 1.1. Problems and solutions

| Problem | Solution |
|---|---|
| History is scattered across chats and paper | Client and vehicle cards, service history |
| The state of a repair is unclear | Statuses, responsible person, event log |
| The estimate differs from the final total | Separate proposed, approved and actual amounts |
| No proof of the condition at intake | Photos, included items and remarks |
| Parts stock balances don't match | Stock movements and operation history |
| Seasonal vehicles get lost in the records | Storage record, location, dates, intake/handover certificate |
| A repeat visit means reconstructing the history | Digital service book |

### 1.2. Goals of the first working release

1. Keep clients and vehicles in the CRM.
2. Record repair work as work orders.
3. See the status, performer and planned due date of every work order.
4. Keep the history of maintenance, repair, tuning and tire service.
5. Record prices and payments.
6. Work on Windows and Android through a browser.

   > **This edition:** a native Android app on the workshop LAN replaces Android via a browser, see [architecture](../architecture.md) §17.

### 1.3. Not in the first version

- Financial and tax accounting.
- Payroll and complex incentive schemes.
- Integrations with all suppliers and marketplaces.
- Automatic VIN decoding.
- A full client portal and native apps.

  > **This edition:** a native Android app for the mobile workspace (owner decision, 2026-12-29), see [architecture](../architecture.md) §17.

- Multi-tenant SaaS commercialization and billing.
- Full offline work.

## 2. Users and permissions

With 2–5 staff, one user can combine roles.

| Role/profile | Capabilities |
|---|---|
| Owner | Full access, users, settings, finance, reports, audit |
| Receptionist/administrator | Clients, vehicles, calendar, work orders, sales, permitted payments |
| Mechanic | Assigned work orders, diagnostics, labor, materials, comments, time |
| Seller/storekeeper | Catalog, stock balances, receipts, reservations, sales |
| Finance user | Payments, refunds and financial reports, as permitted |

Requirements:
- a user is assigned one or more permission sets;
- separate rights: view, create, edit, archive, post, close, view cost and finance data;
- the server and the database check permissions; hiding a button is not protection;

  > **This edition:** no RLS: permissions are enforced in the server, plus DB constraints and triggers, see [architecture](../architecture.md) §17.

- deactivating a user blocks new sessions but keeps the history of their actions;
- permission changes are written to the audit log.

## 3. Seven business lines

### 3.1. Repair

A work order with a complaint, diagnostics, labor, materials, a performer, an estimate, approval, statuses, a final total and payment.

### 3.2. Maintenance and servicing

The maintenance work order type («ТО»), operation templates, mileage/engine-hour readings, procedures performed, recommendations and the next service. The history is built from closed work orders.

### 3.3. Parts sales

A product catalog, part number/SKU, price, stock balance, sale, payment, stock write-off and return. A sale can be linked to a client, a vehicle or a work order.

### 3.4. Vehicle sales

The card of a vehicle for sale: identifiers, condition, photos, documents, purchase and selling price, status. A sale links the unit to a buyer; a second active sale of the same unit is forbidden.

### 3.5. Seasonal storage

A record/contract: client, vehicle, intake date, planned and actual handover date, location, condition, included items, photos, rate, payments, responsible person. Extensions are possible, as are linked work orders for lay-up/recommissioning.

### 3.6. Tuning and modification

The tuning work order type («Тюнинг»), a description of the desired result, an estimate, installed components, before/after photos, and a record of the changes in the vehicle's history.

### 3.7. Tire service

The tire service work order type («Шиномонтаж»), operations per wheel/axle, tire size and type, materials from stock, the performer and the price. The history is kept on the vehicle's card.

## 4. Navigation and main screens

Menu: Home; Work orders; Calendar; Clients; Vehicles; Inventory; Sales; Storage; Finance; Reports; Settings.

Required screens: sign-in; dashboard; work order list and card; creating/editing a work order; client list and card; vehicle list and card; calendar; product catalog and stock movements; sales list; catalog of vehicles for sale; storage list and card; payments; users, roles and settings.

On Android the menu collapses, forms use a single column, and tables turn into cards or scroll comfortably. The main actions are reachable in 1–2 steps.

> **This edition:** a native Android app on the workshop LAN replaces Android via a browser, see [architecture](../architecture.md) §17.

## 5. End-to-end scenarios

### A. Intake for repair

Find/create the client → find/create the vehicle → create a work order → enter the complaint, date, readings and condition → attach photos → assign a mechanic and a due date → diagnostics and labor → approval → repair → quality check → closing, payment/debt → entry in the vehicle's history.

### B. Scheduled maintenance

Select the vehicle and its past history → create a maintenance work order → add operations from a template or manually → record the readings → enter recommendations and the next maintenance → close the work order.

### C. Parts sale

Find the product by name/SKU/barcode → check the stock balance → create a sale → link a client/vehicle/work order if needed → post the write-off and the payment/debt → a return is a separate document.

### D. Vehicle sale

Create the unit's card → enter the VIN/frame number, condition, photos, documents and prices → reservation/sale to a buyer → post the payment and the transfer documents → change the status to "Sold" («Продана»).

### E. Seasonal storage

Take in the vehicle and record its condition, included items and photos → assign the location, dates, rate and responsible person → monitor active contracts → extend if needed → complete the handover.

### F. Tuning and tire service

Use a separate work order type; add operations, components, an estimate, the performer and the result. For tuning: the configuration and before/after photos; for tire service: wheel/tire data and materials.

## 6. Product rules

- A client can have several vehicles.
- A work order for a vehicle must be linked to a client and a vehicle.
- The backend checks that the client–vehicle link is allowed.
- Mileage and engine hours are different reading types; their history is not overwritten.
- A reading lower than the previous one requires a special permission and a reason.
- The approved estimate and the actual total are stored separately.
- Closed documents are not physically deleted.
- The stock balance changes only through a stock movement.
- A return is a separate operation, not a deletion of the original sale.
- A vehicle unit that has already been sold cannot be sold again.
- Changes of status, amount, payment and responsible person have an author and a time.
- Time is displayed in the workshop's timezone.
