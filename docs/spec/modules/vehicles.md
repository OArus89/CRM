# 9.3. Vehicles

Spec §9.3 (original: [`source/motoservice-prd-technical-spec-v1.md`](../source/motoservice-prd-technical-spec-v1.md)). Priorities as defined in [§9](README.md).

Fields: category, make, model, year, VIN/frame number, registration number, engine displacement, color, notes, photos, current client, status. Categories: motorcycle, scooter/moped, ATV, snowmobile; the list is extensible.

Readings: mileage and engine hours are different measurement types, each with a unit, a date, an author and a source. The system keeps the history of readings.

| ID | Requirement | Priority |
|---|---|---|
| VEH-001 | Creating/editing the vehicle card | P0 |
| VEH-002 | Link to a client | P0 |
| VEH-003 | Search by VIN/frame number/registration number/make/model | P0 |
| VEH-004 | Separate mileage and engine hours | P0 |
| VEH-005 | History of readings | P1 |
| VEH-006 | Photos and documents | P1 |
| VEH-007 | Service and sales history | P0 |
| VEH-008 | History of owners | P2 |
