# Glossary

The Russian domain terms of the spec ([original](source/motoservice-prd-technical-spec-v1.md)), the English term these docs use for each, and the code name where one already exists. Code names come from the spec itself (the §10 tables, the status codes in §9.4, §9.10 and §9.11, the §11 operations), from CLAUDE.md and from [architecture](../architecture.md) §9; where this edition's schema names a thing otherwise, as for users and permissions, the code name is the schema's, followed by the spec's. A dash means that no code name exists yet.

## Workshop and people

| Russian | English in these docs | Code name |
|---|---|---|
| мастерская | workshop | `workshops`; `workshop_id` on every business table |
| направление (бизнеса) | business line: repair, maintenance and servicing, parts sales, vehicle sales, seasonal storage, tuning and modification, tire service | — |
| сотрудник | staff member | — |
| пользователь | user | `users`, each of one workshop; the spec's `profiles` |
| членство | membership | `users.workshop_id`; the spec's `workshop_members` |
| владелец | owner (of the workshop) | — |
| владелец продукта | product owner | — |
| приёмщик/администратор | receptionist/administrator | — |
| механик | mechanic | — |
| продавец/кладовщик | seller/storekeeper | — |
| финансовый пользователь | finance user | — |
| ответственный | responsible person: the staff member answerable for a work order, storage record or appointment; CLAUDE.md's audit rule calls this the assignee | — |
| исполнитель | performer: a staff member who does the work; a work order has a responsible person and performers (`WO-007`) | — |
| назначение | assignment | `work_order_assignments` |

## Access and audit

| Russian | English in these docs | Code name |
|---|---|---|
| роль/профиль | role/profile | a preset: `permission_sets.preset` (owner, receptionist, mechanic, seller, finance), given through `user_permission_sets`; the spec's `roles` and `member_roles` |
| разрешение | permission | a code of the permission catalog (`packages/domain/src/permissions.ts`), listed for a set the workshop made in `permission_set_permissions`; the spec's `permissions` and `role_permissions` |
| набор разрешений | permission set | `permission_sets`: a preset, or a set the workshop made |
| права | rights, in §0 and in the §2 list of rights: view, create, edit, archive, post, close, view cost and finance data; permission(s) elsewhere | — |
| вход, выход | sign-in, sign-out | — |
| приглашение | invitation | — |
| отключение пользователя | deactivating a user | `users.status` `deactivated` |
| публичная регистрация | public registration | — |
| восстановление пароля | password recovery | — |
| сессия | session | `sessions` |
| аудит | audit; the audit log | `audit_log` |
| журнал событий | event log | — |

## Clients

| Russian | English in these docs | Code name |
|---|---|---|
| клиент | client: the workshop's customer, an individual or an organization | `clients` |
| физлицо, физическое лицо | individual | — |
| организация | organization | — |
| контактное лицо | contact person | — |
| дубль | duplicate | — |
| архивирование | archiving | — |
| покупатель | buyer | — |
| клиентский кабинет | client portal | — |

## Vehicles and readings

| Russian | English in these docs | Code name |
|---|---|---|
| техника, мототехника | vehicle: a motorcycle, scooter/moped, ATV, snowmobile, etc.; "motorcycles" in §0, where the spec names them beside powersports vehicles | `vehicles` |
| powersports-техника | powersports vehicles | — |
| единица техники | vehicle unit | — |
| мотоцикл | motorcycle | — |
| скутер/мопед | scooter/moped | — |
| квадроцикл | ATV | — |
| снегоход | snowmobile | — |
| категория (техники) | category | — |
| марка | make | — |
| VIN/номер рамы, VIN/рама | VIN/frame number | — |
| регистрационный номер, регномер | registration number | — |
| объём двигателя | engine displacement | — |
| текущий клиент | current client | `client_id` in `vehicles` |
| карточка | card: the screen and record of a client, vehicle, work order or storage record | — |
| показание | reading | `vehicle_readings` |
| пробег | mileage, a reading type | — |
| моточасы | engine hours, a reading type | — |
| история обслуживания, сервисная история | service history | — |
| цифровая сервисная книжка | digital service book | — |
| цифровой гараж | digital garage | — |
| история владельцев | history of owners (`VEH-008`) | — |

## Work orders

| Russian | English in these docs | Code name |
|---|---|---|
| заказ-наряд; заказ (short form) | work order | `work_orders` |
| рабочая карточка | job card | — |
| тип заказа | work order type | — (CLAUDE.md names the six types in prose; none has a code yet) |
| ремонт | repair | — |
| ТО | maintenance | — |
| обслуживание | servicing, service | — |
| тюнинг и доработка | tuning and modification | — |
| шиномонтаж | tire service | — |
| диагностика | diagnostics | status `diagnostics` |
| прочая услуга | other service | — |
| приём, приёмка (техники) | intake | — |
| дата приёма | intake date | — |
| состояние при приёмке | condition at intake | — |
| замечания | remarks | — |
| жалоба | complaint | — |
| срок, плановый срок | due date, planned due date | — |
| смета | estimate | — |
| предложенная смета | proposed estimate | — |
| согласованная смета | approved estimate | versioned in `work_order_approvals` |
| согласование | approval (of an estimate) | `approve_estimate`; `work_order_approvals` |
| фактическая сумма | actual total | — |
| итог, итоговая сумма | final total | — |
| результат | result | — |
| материалы | materials | — |
| вложения | attachments | `attachments` |
| история статусов | status history | `work_order_status_history` |
| контроль качества | quality check | status `quality_check` |
| закрытие | closing | `close_work_order`; status `closed` |
| выдача | handover: giving a vehicle back to its client | for storage: `complete_storage_return`, status `returned` |
| дата выдачи | handover date | — |
| рекомендации | recommendations | — |
| шаблон | template | — |
| интервал | interval | — |
| напоминание | reminder | — |
| уведомление | notification | — |
| конфигурация | configuration (tuning) | — |
| компоненты, установленное оборудование | components, installed equipment (tuning) | — |
| операции по колёсам/осям | operations per wheel/axle (tire service) | — |

## Labor and the price list

| Russian | English in these docs | Code name |
|---|---|---|
| работа, строка работ | labor line: a service or operation line with a quantity, a price and a performer | `work_order_items` |
| работы | labor | — |
| операция | operation | — |
| услуга | service | `services` |
| прайс-лист, справочник услуг | price list, service catalog | `services` |
| snapshot | snapshot: the name and price copied into a document line | — |
| количество | quantity | — |
| скидка | discount | — |
| единица измерения | unit of measure | — |
| нормо-часы | standard labor hours | — |
| фактическое время | actual time | — |

## Inventory

| Russian | English in these docs | Code name |
|---|---|---|
| склад | inventory (the module and its menu item); stock, as in "materials from stock" (§3.7); warehouse (`INV-009`, §19 question 6) | — |
| товар | product: a part, tire, consumable or other item for sale | `products` |
| запчасть | part | — |
| расходник | consumable | — |
| шина | tire | — |
| каталог товаров | product catalog | `products` |
| артикул/SKU | part number/SKU | — |
| штрихкод | barcode | — |
| сканирование | scanning | `POST /api/v1/scan/resolve` (CLAUDE.md) |
| бренд | brand | — |
| поставщик | supplier | — |
| закупочная цена | purchase price | — |
| розничная цена | retail price | — |
| себестоимость | cost: what the workshop paid | — |
| место хранения (товаров) | stock location | `stock_locations` |
| складское движение, движение | stock movement | `stock_movements` |
| остаток | stock balance | derived from posted `stock_movements`; architecture §9 allows a `stock_balances` cache |
| минимальный остаток | minimum stock level | — |
| поступление | receipt | `post_stock_receipt` |
| списание | write-off | — |
| списание в заказ | write-off to a work order | — |
| возврат от клиента, возврат поставщику | return from a client, return to a supplier | — |
| корректировка | correction | — |
| перемещение | transfer | — |
| резерв, снятие резерва | reservation, release of a reservation | — |
| проведение, провести | posting, to post | `post_stock_receipt`, `post_sale` |
| проведённый | posted | — |
| документ-источник | source document | — |

## Sales

| Russian | English in these docs | Code name |
|---|---|---|
| продажа, продажа запчастей | sale, parts sale | `sales` |
| строка товаров, строка продажи | product line, sale line | `sale_items` |
| черновик | draft | `draft` is a work order status; the spec names no sale statuses |
| возврат (продажи) | return | `return_sale` |
| обратное движение | reverse movement | — |
| отмена | cancellation | status `cancelled` (work orders, storage contracts) |

## Vehicle sales

| Russian | English in these docs | Code name |
|---|---|---|
| продажа мототехники | vehicle sale | `vehicle_sales` |
| единица техники в продаже, техника в продаже | vehicle for sale | `vehicle_stock` |
| цена предложения | asking price | — |
| продажная цена | selling price | — |
| источник/поставщик | source/supplier | — |
| документы передачи | transfer documents | — |
| собственный товар | own stock | — |
| комиссионная продажа | consignment sale | — |

## Seasonal storage

| Russian | English in these docs | Code name |
|---|---|---|
| сезонное хранение | seasonal storage | — |
| хранение | storage: a period during which a client's vehicle is kept on the workshop's premises | — |
| запись хранения, договор хранения | storage record, storage contract | `storage_contracts`; `create_storage_contract` |
| место, ячейка (хранения техники) | storage location, slot | `storage_locations` |
| вместимость | capacity | — |
| тариф | rate | — |
| продление | extension | status `extended` |
| комплектность | included items: what is handed over with the vehicle | — |
| состояние | condition | — |
| приём, выдача, перемещение (события хранения) | intake, handover, transfer (storage events) | `storage_events` |
| выдача (с хранения) | handover from storage | `complete_storage_return`; status `returned` |
| акт приёма, акт выдачи, акт хранения | intake certificate, handover certificate, storage certificate | — |
| консервация/расконсервация | lay-up/recommissioning: preparing a vehicle for storage, and for use again | — |
| календарь занятости | occupancy calendar | — |

## Payments and finance

| Russian | English in these docs | Code name |
|---|---|---|
| платёж, оплата | payment | `payments`; `register_payment` |
| частичная оплата | partial payment | — |
| доплата | additional payment | — |
| возврат (денег) | refund | — |
| задолженность, долг | debt | — |
| способ оплаты | payment method | — |
| направление (платежа) | direction | — |
| сумма | amount, for the sum of a document or a payment; totals, where the spec speaks of sums in general (§8, §10.2) | — |
| неоплаченные суммы | unpaid amounts | — |
| стоимость | price: what the client pays | — |
| финансовая запись | financial record | — |
| корректировка оплаты, финансовая корректировка | payment correction, financial correction | — |
| финансы | finance | — |
| расходы | expenses | `expenses` |
| выручка | revenue | — |
| прибыль | profit | — |
| фискальная касса, кассовое оборудование | fiscal cash register, cash register equipment | — |
| чек | fiscal receipt | — |
| бухгалтерия, бухгалтерский учёт | accounting; financial accounting, in "financial and tax accounting" (§1.3) | — |
| валюта | currency | `currency` in `workshops` |
| денежные поля | money fields | the `Money` type in `packages/domain` (CLAUDE.md) |

## Appointments and calendar

| Russian | English in these docs | Code name |
|---|---|---|
| запись (в календаре) | appointment | `appointments` |
| записать клиента | book the client in | — |
| календарь | calendar | — |
| перенос (записи) | rescheduling | — |
| пересечение | overlap | — |
| пост | service bay | — |
| расписание ресурсов | resource schedule | — |

## Files, dashboard and reports

| Russian | English in these docs | Code name |
|---|---|---|
| фото и документы | photos and documents | `attachments` |
| хранилище (файлов) | file storage | — |
| публичная ссылка | public link | — |
| главная панель | dashboard | — |
| загрузка (механиков) | workload | — |
| просрочки | overdue items | — |
| отчёт | report | — |

## Platform and operations

| Russian | English in these docs | Code name |
|---|---|---|
| часовой пояс мастерской | the workshop's timezone | `timezone` in `workshops` |
| серверная операция | server operation | the §11 names, such as `create_work_order`: use cases in `packages/api` (CLAUDE.md) |
| idempotency key, уникальный ID операции | idempotency key, unique operation ID | `Idempotency-Key`, stored with the result in `operations` (CLAUDE.md) |
| идемпотентность | idempotency | — |
| офлайн-режим, автономный режим | offline mode | — |
| резервное копирование, резервная копия | backup | — |
| восстановление | restore; recovery, as the §13 category | — |
| миграция | migration | — |
| окружение | environment | — |
| юрисдикция | jurisdiction | — |
| персональные данные | personal data | — |
| сроки хранения (данных) | retention periods | — |

## Spec and delivery

| Russian | English in these docs | Code name |
|---|---|---|
| продуктовая спецификация (PRD) | product specification (PRD) | — |
| техническое задание (ТЗ) | technical specification | — |
| релиз | release: R0–R4 (§16) | — |
| этап | stage | — |
| первое рабочее ядро | first working core (P0) | — |
| приёмка (продукта), критерии приёмки | acceptance, acceptance criteria | — |
| пилот, пилотная эксплуатация | pilot, pilot operation | — |
| прототип | prototype | — |
| открытые решения | open decisions | — |

## Statuses

The spec gives codes for the work order, vehicle-for-sale and storage statuses, and Russian wording for only some of them; the first column shows that wording where the spec has it. For appointments it gives Russian names and no codes.

### Work order (§9.4)

| Russian in the spec | English in these docs | Code name |
|---|---|---|
| — | draft | `draft` |
| — | accepted | `accepted` |
| диагностика | diagnostics | `diagnostics` |
| ожидание согласования (§9.15) | awaiting approval | `awaiting_approval` |
| ожидание запчастей (§9.15) | awaiting parts | `awaiting_parts` |
| — | in progress | `in_progress` |
| контроль качества | quality check | `quality_check` |
| готовые к выдаче (§9.15) | ready for handover | `ready` |
| закрытый (заказ) | closed | `closed` |
| — | on hold | `on_hold` |
| — | cancelled | `cancelled` |

### Vehicle for sale (§9.10)

| Russian in the spec | English in these docs | Code name |
|---|---|---|
| — | preparation | `preparation` |
| в продаже | for sale | `for_sale` |
| резерв | reserved | `reserved` |
| «Продана» (§5 D) | sold | `sold` |
| — | withdrawn | `withdrawn` |

### Storage contract (§9.11)

| Russian in the spec | English in these docs | Code name |
|---|---|---|
| — | planned | `planned` |
| активный (договор) | active | `active` |
| продление | extended | `extended` |
| — | ready for pickup | `ready_for_pickup` |
| — | returned | `returned` |
| — | cancelled | `cancelled` |

### Appointment (§9.13)

| Russian in the spec | English in these docs | Code name |
|---|---|---|
| ожидает подтверждения | awaiting confirmation | — |
| подтверждена | confirmed | — |
| прибыл | arrived | — |
| завершена | completed | — |
| отменена | cancelled | — |
| не явился | no-show | — |

## Navigation (§4)

| Russian menu item | English in these docs | Code name |
|---|---|---|
| Главная | Home | — |
| Заказы | Work orders | — |
| Календарь | Calendar | — |
| Клиенты | Clients | — |
| Техника | Vehicles | — |
| Склад | Inventory | — |
| Продажи | Sales | — |
| Хранение | Storage | — |
| Финансы | Finance | — |
| Отчёты | Reports | — |
| Настройки | Settings | — |

## Words with several meanings

| Russian | English, by context | Code name |
|---|---|---|
| приёмка, приём | intake of a vehicle (for example §5 A, §9.4); acceptance of the product (Part III, §17) | — |
| выдача | handover of a vehicle to its client; the storage code names call it a return | `complete_storage_return`, `returned` |
| возврат | return of goods (§9.8, §9.9); refund of money (§2, §9.12) | `return_sale` |
| хранение | seasonal storage of vehicles; storage of data (§8, §12) | — |
| место хранения | stock location for products (§9.8); storage location for vehicles (§9.11) | `stock_locations`; `storage_locations` |
| резерв | reservation of stock or of a vehicle for sale | status `reserved` (vehicles for sale) |
| резервирование, резервное копирование, резервная копия | backup (§8, §12–§15, §17, §21) | — |
| запись | appointment (§9.13); storage record (§3.5, §9.11); also simply recording something | `appointments`; `storage_contracts` |
| клиент | the workshop's customer; in §12, the client side of the software | `clients` |
| поступления | stock receipts (§2, §16); in the §9.15 report list the original doesn't say whether stock receipts or incoming payments are meant | — |
| операция | labor operation (§3, §5); stock or financial operation (§20); server operation (§11) | — |
| загрузка | workload (§1, §9.15); loading data (§8, §20); upload (§14) | — |
| масштабирование | zoom (§13, accessibility); scalability (§13, scaling) | — |
| диагностика | a work order type; a work order status; the diagnostic findings (§9.4) | `diagnostics` |
