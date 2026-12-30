# 9.12. Payments and finance

Spec §9.12 (original: [`source/motoservice-prd-technical-spec-v1.md`](../source/motoservice-prd-technical-spec-v1.md)). Priorities as defined in [§9](README.md).

A payment is a separate entity linked to a document. Supported: partial payment, additional payment, refund, debt, payment method and date. The paid amount is calculated from posted payments and refunds. Posted financial records are not deleted.

The module does not replace a fiscal cash register, accounting or tax reporting. The country of operation and the requirements for fiscal receipts and cash register equipment are determined separately.
