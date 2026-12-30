# 9.4. Work orders

Spec §9.4 (original: [`source/motoservice-prd-technical-spec-v1.md`](../source/motoservice-prd-technical-spec-v1.md)). Priorities as defined in [§9](README.md).

Types: repair, maintenance, tuning, tire service, diagnostics, other service.

Fields: number, client, vehicle, type, intake date, planned due date, complaint, condition at intake, readings, responsible person, performers, diagnostics, labor lines, materials, proposed/approved estimate, actual total, payments, attachments, handover date and result.

Proposed statuses: `draft` → `accepted` → `diagnostics` → `awaiting_approval` → `awaiting_parts` → `in_progress` → `quality_check` → `ready` → `closed`. Additional: `on_hold`, `cancelled`.

Transitions are controlled by rules. Closing does not automatically mean full payment: debt is shown separately.

| ID | Requirement | Priority |
|---|---|---|
| WO-001 | A number unique within the workshop | P0 |
| WO-002 | Link to the client and the client's vehicle | P0 |
| WO-003 | Server-side check of the client/vehicle link | P0 |
| WO-004 | Type, status, intake date and planned due date | P0 |
| WO-005 | Complaint, diagnostics and result | P0 |
| WO-006 | Labor lines with quantity and price | P0 |
| WO-007 | Responsible person and performers | P0 |
| WO-008 | History of statuses and changes | P0 |
| WO-009 | Estimate versioning and recording of the approval | P1 |
| WO-010 | Actual total separate from the estimate | P0 |
| WO-011 | Intake photos and attachments | P1 |
| WO-012 | Work order PDF/printing | P1 |
| WO-013 | Quality check before handover | P1 |
| WO-014 | Service history after closing | P0 |

> **This edition:** `WO-012`: browser print, with «Сохранить как PDF», replaces PDF generation, see [architecture](../../architecture.md) §17.
