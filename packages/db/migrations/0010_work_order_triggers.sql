-- Work orders (docs/modules/work-orders.md, Data): the database keeps what the server must never
-- do, whatever it does. An order is never deleted, and once closed or cancelled it never changes
-- again (decision 7), nor do its lines, its assignments and its approvals: closing and cancelling
-- write the order's row in one UPDATE, and these triggers, which test the status it had, refuse any
-- later one. Comments, which never change the order's row, still join a closed or cancelled order.
-- The status history, the approvals and the comments are append-only.
--
-- A later migration that rebuilds one of these tables drops its triggers: schema.test.ts lists
-- every trigger expected after all migrations, and fails on a missing one. Rebuilding work_orders
-- must first drop the seven triggers on work_order_items, work_order_assignments and
-- work_order_approvals, which read work_orders, and create them again after, or its
-- ALTER TABLE ... RENAME fails: since SQLite 3.26 that parses every trigger again, and these name
-- the table the rebuild has just dropped. A backfill that updates closed or cancelled orders, or
-- their lines, assignments or approvals, must drop the *_when_final triggers it hits and create
-- them again after.
CREATE TRIGGER `work_orders_no_delete` BEFORE DELETE ON `work_orders`
BEGIN
	SELECT RAISE(ABORT, 'work_orders are never deleted: an order no longer wanted is cancelled');
END;
--> statement-breakpoint
CREATE TRIGGER `work_orders_no_update_when_final` BEFORE UPDATE ON `work_orders`
WHEN OLD.status IN ('closed', 'cancelled')
BEGIN
	SELECT RAISE(ABORT, 'a closed or cancelled work order never changes');
END;
--> statement-breakpoint
CREATE TRIGGER `work_order_items_no_insert_when_final` BEFORE INSERT ON `work_order_items`
WHEN (SELECT status FROM work_orders WHERE id = NEW.work_order_id) IN ('closed', 'cancelled')
BEGIN
	SELECT RAISE(ABORT, 'the lines of a closed or cancelled work order never change');
END;
--> statement-breakpoint
CREATE TRIGGER `work_order_items_no_update_when_final` BEFORE UPDATE ON `work_order_items`
WHEN (SELECT status FROM work_orders WHERE id = OLD.work_order_id) IN ('closed', 'cancelled')
	OR (SELECT status FROM work_orders WHERE id = NEW.work_order_id) IN ('closed', 'cancelled')
BEGIN
	SELECT RAISE(ABORT, 'the lines of a closed or cancelled work order never change');
END;
--> statement-breakpoint
CREATE TRIGGER `work_order_items_no_delete_when_final` BEFORE DELETE ON `work_order_items`
WHEN (SELECT status FROM work_orders WHERE id = OLD.work_order_id) IN ('closed', 'cancelled')
BEGIN
	SELECT RAISE(ABORT, 'the lines of a closed or cancelled work order never change');
END;
--> statement-breakpoint
CREATE TRIGGER `work_order_assignments_no_insert_when_final` BEFORE INSERT ON `work_order_assignments`
WHEN (SELECT status FROM work_orders WHERE id = NEW.work_order_id) IN ('closed', 'cancelled')
BEGIN
	SELECT RAISE(ABORT, 'the assignments of a closed or cancelled work order never change');
END;
--> statement-breakpoint
CREATE TRIGGER `work_order_assignments_no_update_when_final` BEFORE UPDATE ON `work_order_assignments`
WHEN (SELECT status FROM work_orders WHERE id = OLD.work_order_id) IN ('closed', 'cancelled')
	OR (SELECT status FROM work_orders WHERE id = NEW.work_order_id) IN ('closed', 'cancelled')
BEGIN
	SELECT RAISE(ABORT, 'the assignments of a closed or cancelled work order never change');
END;
--> statement-breakpoint
CREATE TRIGGER `work_order_assignments_no_delete_when_final` BEFORE DELETE ON `work_order_assignments`
WHEN (SELECT status FROM work_orders WHERE id = OLD.work_order_id) IN ('closed', 'cancelled')
BEGIN
	SELECT RAISE(ABORT, 'the assignments of a closed or cancelled work order never change');
END;
--> statement-breakpoint
CREATE TRIGGER `work_order_approvals_no_insert_when_final` BEFORE INSERT ON `work_order_approvals`
WHEN (SELECT status FROM work_orders WHERE id = NEW.work_order_id) IN ('closed', 'cancelled')
BEGIN
	SELECT RAISE(ABORT, 'a closed or cancelled work order takes no new approval');
END;
--> statement-breakpoint
CREATE TRIGGER `work_order_approvals_no_update` BEFORE UPDATE ON `work_order_approvals`
BEGIN
	SELECT RAISE(ABORT, 'work_order_approvals is append-only: approvals are never changed');
END;
--> statement-breakpoint
CREATE TRIGGER `work_order_approvals_no_delete` BEFORE DELETE ON `work_order_approvals`
BEGIN
	SELECT RAISE(ABORT, 'work_order_approvals is append-only: approvals are never removed');
END;
--> statement-breakpoint
CREATE TRIGGER `work_order_status_history_no_update` BEFORE UPDATE ON `work_order_status_history`
BEGIN
	SELECT RAISE(ABORT, 'work_order_status_history is append-only: its entries are never changed');
END;
--> statement-breakpoint
CREATE TRIGGER `work_order_status_history_no_delete` BEFORE DELETE ON `work_order_status_history`
BEGIN
	SELECT RAISE(ABORT, 'work_order_status_history is append-only: its entries are never removed');
END;
--> statement-breakpoint
CREATE TRIGGER `work_order_comments_no_update` BEFORE UPDATE ON `work_order_comments`
BEGIN
	SELECT RAISE(ABORT, 'work_order_comments is append-only: comments are never changed');
END;
--> statement-breakpoint
CREATE TRIGGER `work_order_comments_no_delete` BEFORE DELETE ON `work_order_comments`
BEGIN
	SELECT RAISE(ABORT, 'work_order_comments is append-only: comments are never removed');
END;
