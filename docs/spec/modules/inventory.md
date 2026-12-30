# 9.8. Inventory

Spec §9.8 (original: [`source/motoservice-prd-technical-spec-v1.md`](../source/motoservice-prd-technical-spec-v1.md)). Priorities as defined in [§9](README.md).

Entities: product, category, SKU/part number, barcode, brand, unit of measure, purchase/retail price, minimum stock level, stock location, supplier and movement.

Movement types: receipt, write-off to a work order, sale, return from a client, return to a supplier, correction, transfer, reservation/release of a reservation.

| ID | Requirement | Priority |
|---|---|---|
| INV-001 | Catalog of products and consumables | P1 |
| INV-002 | Search by name and SKU | P1 |
| INV-003 | Receipt | P1 |
| INV-004 | Write-off to a work order | P1 |
| INV-005 | Sale and write-off | P1 |
| INV-006 | Return/correction as a separate document | P1 |
| INV-007 | Stock balance and movement history | P1 |
| INV-008 | Reservations and minimum stock levels | P2 |
| INV-009 | Several warehouses/zones | P2 |

The stock balance is computed from posted movements. Editing the balance by hand is forbidden; a correction is created as a document with a reason and an author. When stock is insufficient, posting a sale is blocked unless the owner has explicitly enabled another mode.
