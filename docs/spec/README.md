# MotoService CRM spec, in English

This folder holds the English translation of the product and technical spec for MotoService CRM (version 1.0, a draft for approval dated 2026-12-28). It is split into one file per part or module, and keeps the original's section numbers, headings and requirement IDs.

- **Source of truth:** the Russian original, [source/motoservice-prd-technical-spec-v1.md](source/motoservice-prd-technical-spec-v1.md). It is frozen and never edited. If the translation and the original ever disagree, the original wins, and the translation gets fixed.
- **This edition:** the self-hosted edition deviates from the spec where [architecture](../architecture.md) §17 lists a deviation. A `> **This edition:**` note marks each spot the deviation applies to. Apart from file headers and index tables, these notes are the only text that isn't in the original.
- **Open decisions:** spec §19 lists the owner's open questions; [architecture](../architecture.md) §19 records the decisions made since and the defaults until the rest are decided.
- **Terms:** [glossary.md](glossary.md) maps the Russian domain terms to the English terms used here and to their code names.

## How to cite

Cite the original's section number and the requirement ID, and link the English file: for example spec §9.4, `WO-003` ([modules/work-orders.md](modules/work-orders.md)). The numbers and IDs are the same in the translation and in the original, so a citation is valid in both.

- Requirement IDs exist only in §9.1–§9.4 and §9.8 (`AUTH`, `CLI`, `VEH`, `WO`, `INV`). Elsewhere, cite the section, and the scenario or list item where there is one: spec §5 C, spec §15 critical case 4.
- Name the document along with the section: spec §17 is the MVP acceptance criteria, while architecture §17 lists the deviations.

## Sections

| Original section | File |
|---|---|
| Front matter: title, version, status, platforms, style | [product.md](product.md) |
| §0 Starting conditions, with the terms | [product.md](product.md) |
| Part I. Product specification (PRD) | [product.md](product.md) |
| §1 Vision and value, §1.1–§1.3 | [product.md](product.md) |
| §2 Users and permissions | [product.md](product.md) |
| §3 Seven business lines, §3.1–§3.7 | [product.md](product.md) |
| §4 Navigation and main screens | [product.md](product.md) |
| §5 End-to-end scenarios A–F | [product.md](product.md) |
| §6 Product rules | [product.md](product.md) |
| Part II. Technical specification | [technical.md](technical.md) |
| §7 Platform requirements | [technical.md](technical.md) |
| §8 Proposed architecture | [technical.md](technical.md) |
| §9 Functional requirements: the priorities P0–P2 | [modules/README.md](modules/README.md) |
| §9.1 Authentication and users | [modules/auth.md](modules/auth.md) |
| §9.2 Clients | [modules/clients.md](modules/clients.md) |
| §9.3 Vehicles | [modules/vehicles.md](modules/vehicles.md) |
| §9.4 Work orders | [modules/work-orders.md](modules/work-orders.md) |
| §9.5 Price list and labor | [modules/price-list.md](modules/price-list.md) |
| §9.6 Maintenance | [modules/maintenance.md](modules/maintenance.md) |
| §9.7 Tuning and tire service | [modules/tuning-and-tire-service.md](modules/tuning-and-tire-service.md) |
| §9.8 Inventory | [modules/inventory.md](modules/inventory.md) |
| §9.9 Parts sales | [modules/parts-sales.md](modules/parts-sales.md) |
| §9.10 Vehicle sales | [modules/vehicle-sales.md](modules/vehicle-sales.md) |
| §9.11 Seasonal storage | [modules/storage.md](modules/storage.md) |
| §9.12 Payments and finance | [modules/payments.md](modules/payments.md) |
| §9.13 Appointments and calendar | [modules/appointments.md](modules/appointments.md) |
| §9.14 Photos and documents | [modules/files.md](modules/files.md) |
| §9.15 Dashboard and reports | [modules/dashboard-and-reports.md](modules/dashboard-and-reports.md) |
| §10 Data model, §10.1–§10.2 | [data-model.md](data-model.md) |
| §11 Server operations/API | [technical.md](technical.md) |
| §12 Security and personal data | [technical.md](technical.md) |
| §13 Non-functional requirements | [technical.md](technical.md) |
| §14 Backups and operations | [technical.md](technical.md) |
| §15 Testing and critical checks | [technical.md](technical.md) |
| Part III. Implementation plan and acceptance | [delivery.md](delivery.md) |
| §16 Releases, R0–R4 | [delivery.md](delivery.md) |
| §17 MVP acceptance criteria | [delivery.md](delivery.md) |
| §18 Risks | [delivery.md](delivery.md) |
| §19 Open decisions for the product owner | [delivery.md](delivery.md) |
| §20 Limitations of the current prototype and launch conditions | [delivery.md](delivery.md) |
| §21 Final definition of product readiness | [delivery.md](delivery.md) |

## Translation notes

- Where the original runs a list into one paragraph (§2, §8, §15, §17, §20, §21), the translation shows it as a list. Dates are in ISO format.
- Russian appears only in the glossary and where the original quotes UI text: the work order type names «ТО», «Тюнинг» and «Шиномонтаж», and the status «Продана». Architecture §17's «Сохранить как PDF» is quoted in one of the notes.
