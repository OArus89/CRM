# 9.9. Parts sales

Spec §9.9 (original: [`source/motoservice-prd-technical-spec-v1.md`](../source/motoservice-prd-technical-spec-v1.md)). Priorities as defined in [§9](README.md).

The document holds a number, a client (optional), product lines, quantity, price, discount, amount, payment/debt and status. Posting creates the stock write-off and the financial record in one transaction. A return creates a reverse movement and a payment correction. Cancelling a draft does not change the stock balance.
