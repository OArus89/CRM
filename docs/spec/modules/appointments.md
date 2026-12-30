# 9.13. Appointments and calendar

Spec §9.13 (original: [`source/motoservice-prd-technical-spec-v1.md`](../source/motoservice-prd-technical-spec-v1.md)). Priorities as defined in [§9](README.md).

Creating an appointment with a client, vehicle, service type, time and responsible person. Statuses: awaiting confirmation, confirmed, arrived, completed, cancelled, no-show. Rescheduling and cancellation are kept in the history. An appointment converts into a work order, carrying its data over. Overlaps are checked per mechanic/service bay, if a resource schedule is configured.
