# Part III. Implementation plan and acceptance

Spec Part III, §16–§21 (original: [`source/motoservice-prd-technical-spec-v1.md`](source/motoservice-prd-technical-spec-v1.md)).

## 16. Releases

### Release 0: technical preparation

- auditing and fixing the prototype;
- choosing the jurisdiction and the hosting region;

  > **This edition:** data stays on the workshop's server; personal-data rules still apply to the workshop as data operator, including where backups go, see [architecture](../architecture.md) §17.

- Auth, RLS, roles, migrations;

  > **This edition:** no RLS: permissions are enforced in the server, plus DB constraints and triggers, see [architecture](../architecture.md) §17.

- environments and CI;

  > **This edition:** development, the canary channel and the stable channel, see [architecture](../architecture.md) §17.

- design system.

### Release 1: workshop core

- users and permissions;
- clients and the digital garage;
- work orders, statuses, labor and performers;
- repair, maintenance, tuning and tire service as work order types;
- service history;
- basic payments;
- dashboard and mobile layout.

### Release 2: parts trade

- catalog;
- receipts and movements;
- sales and returns;
- write-off to a work order;
- stock balance and sales reports.

### Release 3: vehicles and storage

- vehicles for sale;
- reservations and sales;
- transfer documents;
- storage, locations and the calendar;
- intake/handover certificates and photos.

### Release 4: automation

- maintenance templates;
- reminders;
- extended reports;
- PWA;
- integrations confirmed by real demand.

The next release starts after the critical tests pass, the blocking bugs are fixed, and the previous stage has run as a pilot.

## 17. MVP acceptance criteria

The MVP is ready for a limited pilot if:
1. The owner signs in securely and manages staff.
2. Roles are checked on the server.
3. A client and a vehicle can be created/found.
4. A work order cannot be linked to another client's vehicle.
5. A work order can be created with a unique number, labor lines, a status and a responsible person.
6. Status changes are kept in the history.
7. A closed work order is visible in the service history.
8. Finance data is not accessible without the permission.
9. The application works on Windows and Android.
10. Backend errors do not lead to a false success.
11. Backup and restore have been tested.
12. Access tests and the main functional tests have been run.
13. The personal-data requirements have been checked before real client data is entered.

## 18. Risks

| Risk | Mitigation |
|---|---|
| The first release's scope is too large | Priorities and a phased launch |
| Data leak | RLS, server-side checks, audit and tests |
| Wrong stock balances | Movements only, transactions, no manual changes |
| Double posting | Idempotency and unique keys |
| An inconvenient interface | Testing the scenarios with staff |
| Data loss | Backups and a restore test |
| An unsuitable jurisdiction | Checking the region and the legal requirements before launch |

> **This edition:** no RLS: permissions are enforced in the server, plus DB constraints and triggers. Data stays on the workshop's server; personal-data rules still apply to the workshop as data operator, including where backups go. See [architecture](../architecture.md) §17.

## 19. Open decisions for the product owner

1. In which country is the workshop registered, and where will the data be stored?

   > **This edition:** data stays on the workshop's server; personal-data rules still apply to the workshop as data operator, including where backups go, see [architecture](../architecture.md) §17.

2. Is only RUB needed, or several currencies?
3. Which payment methods are used?
4. Is integration with a fiscal cash register needed, or are internal records enough?
5. Vehicle sales: the workshop's own stock, consignment sales, or both?
6. One warehouse or several?
7. Is storage tracked by individual slots, or is a list of the vehicles on the premises enough?
8. Storage rate: per day, month, season, or fixed?
9. Are contract and certificate templates of a particular country needed?
10. Is signing an estimate/certificate on a phone needed?
11. Which notification channels have priority?
12. Is an offline mode needed?

    > **This edition:** still no offline mode; the app only queues uploads and postings for retry, see [architecture](../architecture.md) §17.

13. Is tracking of mechanics' working time and pay needed?
14. Are barcodes and scanning with the Android camera needed?

    > **This edition:** answered: yes, in the native app (architecture §14), see [architecture](../architecture.md) §17.

15. Which fields are mandatory at intake for each kind of vehicle?

## 20. Limitations of the current prototype and launch conditions

The prototype built earlier is a demonstration MVP skeleton, not a finished production system. Before real data is loaded, it is necessary to:
- fix the forms when the backend is not configured;
- complete and verify the roles and RLS;

  > **This edition:** no RLS: permissions are enforced in the server, plus DB constraints and triggers, see [architecture](../architecture.md) §17.

- implement the check of the vehicle's link to the client;
- make the stock/financial operations transactional;
- implement private file storage;
- set up audit, backups and restore;
- run functional and security tests.

**Do not store real personal data in the prototype until the conditions above are met.**

## 21. Final definition of product readiness

MotoService CRM is ready for pilot operation in a workshop of 2–5 staff when the team can, in the system:
- find/create a client and their vehicle;
- book the client in and take in the vehicle;
- create a work order, assign a performer and track the statuses;
- record diagnostics, labor, materials, approval and the result;
- record a payment or a debt;
- close the work order and see it in the vehicle's history;
- post a parts sale with a correct stock balance;
- register the sale of a vehicle unit;
- take a vehicle into seasonal storage and complete its handover;
- perform every action with correct permissions, audit and backups.

**End of document.** Once the open decisions are agreed, the document can be broken down into a backlog, SQL migrations, API contracts and test cases.
