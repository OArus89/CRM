# 9.11. Seasonal storage

Spec §9.11 (original: [`source/motoservice-prd-technical-spec-v1.md`](../source/motoservice-prd-technical-spec-v1.md)). Priorities as defined in [§9](README.md).

Storage record: client, vehicle, dates of intake/planned handover/actual handover, location, condition, included items, photos, rate, amount, payments, responsible person and status.

Statuses: `planned`, `active`, `extended`, `ready_for_pickup`, `returned`, `cancelled`.

Functions: a list of vehicles in active storage, an occupancy calendar, extension, a due-date reminder, intake and handover certificates, linked work orders for lay-up/recommissioning. The basic record is P1; location management and automatic notifications are P2.
