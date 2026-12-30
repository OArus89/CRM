# 9.10. Vehicle sales

Spec §9.10 (original: [`source/motoservice-prd-technical-spec-v1.md`](../source/motoservice-prd-technical-spec-v1.md)). Priorities as defined in [§9](README.md).

The unit's card: category, make, model, year, VIN/frame number, condition, photos, documents, purchase price, asking price, source/supplier and status (`preparation`, `for_sale`, `reserved`, `sold`, `withdrawn`).

The sale document links the unit, the buyer, the price, discount, payments, date and transfer documents. Posting is blocked if the unit is already sold. A return/cancellation is a separate operation, with an audit trail.
