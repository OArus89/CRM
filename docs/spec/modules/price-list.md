# 9.5. Price list and labor

Spec §9.5 (original: [`source/motoservice-prd-technical-spec-v1.md`](../source/motoservice-prd-technical-spec-v1.md)). Priorities as defined in [§9](README.md).

The service catalog holds a name, category, description, base price, unit of measure and an active flag. The name and price are copied into the work order line as a snapshot, so that a price list change does not change old documents. A line holds a quantity, price, discount and comment. Standard labor hours and actual time are P2.
