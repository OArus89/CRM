CREATE TABLE `document_counters` (
	`workshop_id` text NOT NULL,
	`document_type` text NOT NULL,
	`last_number` integer NOT NULL,
	PRIMARY KEY(`workshop_id`, `document_type`),
	FOREIGN KEY (`workshop_id`) REFERENCES `workshops`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "document_counters_last_number" CHECK(last_number >= 0)
) STRICT;
--> statement-breakpoint
CREATE TABLE `work_order_approvals` (
	`id` text PRIMARY KEY NOT NULL,
	`workshop_id` text NOT NULL,
	`work_order_id` text NOT NULL,
	`estimate_version` integer NOT NULL,
	`amount` integer NOT NULL,
	`items` text NOT NULL,
	`decision` text NOT NULL,
	`method` text NOT NULL,
	`comment` text,
	`recorded_by` text NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`workshop_id`) REFERENCES `workshops`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`workshop_id`,`work_order_id`) REFERENCES `work_orders`(`workshop_id`,`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`workshop_id`,`recorded_by`) REFERENCES `users`(`workshop_id`,`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "work_order_approvals_estimate_version" CHECK(estimate_version >= 1),
	CONSTRAINT "work_order_approvals_amount" CHECK(amount >= 0),
	CONSTRAINT "work_order_approvals_decision" CHECK(decision IN ('approved', 'declined')),
	CONSTRAINT "work_order_approvals_items" CHECK(json_valid(items))
) STRICT;
--> statement-breakpoint
CREATE UNIQUE INDEX `work_order_approvals_estimate_version` ON `work_order_approvals` (`work_order_id`,`estimate_version`);--> statement-breakpoint
CREATE TABLE `work_order_assignments` (
	`workshop_id` text NOT NULL,
	`work_order_id` text NOT NULL,
	`user_id` text NOT NULL,
	`type` text NOT NULL,
	`assigned_by` text NOT NULL,
	`assigned_at` integer NOT NULL,
	PRIMARY KEY(`work_order_id`, `user_id`, `type`),
	FOREIGN KEY (`workshop_id`,`work_order_id`) REFERENCES `work_orders`(`workshop_id`,`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`workshop_id`,`user_id`) REFERENCES `users`(`workshop_id`,`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`workshop_id`,`assigned_by`) REFERENCES `users`(`workshop_id`,`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "work_order_assignments_type" CHECK(type IN ('responsible', 'performer'))
) STRICT;
--> statement-breakpoint
CREATE UNIQUE INDEX `work_order_assignments_responsible` ON `work_order_assignments` (`work_order_id`) WHERE type = 'responsible';--> statement-breakpoint
CREATE INDEX `work_order_assignments_user` ON `work_order_assignments` (`workshop_id`,`user_id`);--> statement-breakpoint
CREATE TABLE `work_order_comments` (
	`id` text PRIMARY KEY NOT NULL,
	`workshop_id` text NOT NULL,
	`work_order_id` text NOT NULL,
	`author_id` text NOT NULL,
	`text` text NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`workshop_id`) REFERENCES `workshops`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`workshop_id`,`work_order_id`) REFERENCES `work_orders`(`workshop_id`,`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`workshop_id`,`author_id`) REFERENCES `users`(`workshop_id`,`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "work_order_comments_text" CHECK(text <> '')
) STRICT;
--> statement-breakpoint
CREATE INDEX `work_order_comments_order` ON `work_order_comments` (`workshop_id`,`work_order_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `work_order_items` (
	`id` text PRIMARY KEY NOT NULL,
	`workshop_id` text NOT NULL,
	`work_order_id` text NOT NULL,
	`kind` text NOT NULL,
	`service_id` text,
	`name` text NOT NULL,
	`unit` text NOT NULL,
	`quantity` integer NOT NULL,
	`price` integer,
	`discount_bp` integer DEFAULT 0 NOT NULL,
	`amount` integer,
	`comment` text,
	`performer_id` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`workshop_id`) REFERENCES `workshops`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`workshop_id`,`work_order_id`) REFERENCES `work_orders`(`workshop_id`,`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`workshop_id`,`service_id`) REFERENCES `services`(`workshop_id`,`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`workshop_id`,`performer_id`) REFERENCES `users`(`workshop_id`,`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "work_order_items_kind" CHECK(kind IN ('labor', 'material')),
	CONSTRAINT "work_order_items_service" CHECK(kind = 'labor' OR service_id IS NULL),
	CONSTRAINT "work_order_items_performer" CHECK(kind = 'labor' OR performer_id IS NULL),
	CONSTRAINT "work_order_items_name" CHECK(name <> ''),
	CONSTRAINT "work_order_items_quantity" CHECK(quantity BETWEEN 1 AND 1000000),
	CONSTRAINT "work_order_items_price" CHECK(price BETWEEN 0 AND 9999999999),
	CONSTRAINT "work_order_items_discount" CHECK(discount_bp BETWEEN 0 AND 10000),
	CONSTRAINT "work_order_items_amount" CHECK((price IS NULL) = (amount IS NULL) AND ifnull(amount, 0) >= 0)
) STRICT;
--> statement-breakpoint
CREATE INDEX `work_order_items_order` ON `work_order_items` (`workshop_id`,`work_order_id`);--> statement-breakpoint
CREATE TABLE `work_order_status_history` (
	`id` text PRIMARY KEY NOT NULL,
	`workshop_id` text NOT NULL,
	`work_order_id` text NOT NULL,
	`old_status` text,
	`new_status` text NOT NULL,
	`comment` text,
	`author_id` text NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`workshop_id`) REFERENCES `workshops`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`workshop_id`,`work_order_id`) REFERENCES `work_orders`(`workshop_id`,`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`workshop_id`,`author_id`) REFERENCES `users`(`workshop_id`,`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "work_order_status_history_reason" CHECK(new_status NOT IN ('on_hold', 'cancelled') OR (comment IS NOT NULL AND comment <> ''))
) STRICT;
--> statement-breakpoint
CREATE INDEX `work_order_status_history_order` ON `work_order_status_history` (`workshop_id`,`work_order_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `work_orders` (
	`id` text PRIMARY KEY NOT NULL,
	`workshop_id` text NOT NULL,
	`number` integer NOT NULL,
	`type` text NOT NULL,
	`status` text NOT NULL,
	`held_from` text,
	`client_id` text NOT NULL,
	`vehicle_id` text NOT NULL,
	`complaint` text,
	`condition` text,
	`diagnostics` text,
	`result` text,
	`recommendations` text,
	`due_on` text,
	`total` integer NOT NULL,
	`currency` text NOT NULL,
	`accepted_at` integer,
	`closed_at` integer,
	`cancelled_at` integer,
	`created_by` text NOT NULL,
	`version` integer DEFAULT 1 NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`workshop_id`) REFERENCES `workshops`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`workshop_id`,`client_id`) REFERENCES `clients`(`workshop_id`,`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`workshop_id`,`vehicle_id`) REFERENCES `vehicles`(`workshop_id`,`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`workshop_id`,`created_by`) REFERENCES `users`(`workshop_id`,`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "work_orders_number" CHECK(number >= 1),
	CONSTRAINT "work_orders_status" CHECK(status IN ('draft', 'accepted', 'diagnostics', 'awaiting_approval', 'awaiting_parts', 'in_progress', 'quality_check', 'ready', 'closed', 'on_hold', 'cancelled')),
	CONSTRAINT "work_orders_held_from" CHECK((status = 'on_hold' AND held_from IS NOT NULL AND held_from IN ('accepted', 'diagnostics', 'awaiting_approval', 'awaiting_parts', 'in_progress', 'quality_check', 'ready')) OR (status <> 'on_hold' AND held_from IS NULL)),
	CONSTRAINT "work_orders_due_on" CHECK(due_on GLOB '[0-9][0-9][0-9][0-9]-[01][0-9]-[0-3][0-9]'),
	CONSTRAINT "work_orders_total" CHECK(total >= 0),
	CONSTRAINT "work_orders_currency" CHECK(currency GLOB '[A-Z][A-Z][A-Z]'),
	CONSTRAINT "work_orders_accepted_at" CHECK(status = 'cancelled' OR (status = 'draft') = (accepted_at IS NULL)),
	CONSTRAINT "work_orders_closed_at" CHECK((status = 'closed') = (closed_at IS NOT NULL)),
	CONSTRAINT "work_orders_cancelled_at" CHECK((status = 'cancelled') = (cancelled_at IS NOT NULL))
) STRICT;
--> statement-breakpoint
CREATE INDEX `work_orders_status` ON `work_orders` (`workshop_id`,`status`,`number`);--> statement-breakpoint
CREATE INDEX `work_orders_client` ON `work_orders` (`workshop_id`,`client_id`,`number`);--> statement-breakpoint
CREATE INDEX `work_orders_vehicle` ON `work_orders` (`workshop_id`,`vehicle_id`,`number`);--> statement-breakpoint
CREATE UNIQUE INDEX `work_orders_workshop_id` ON `work_orders` (`workshop_id`,`id`);--> statement-breakpoint
CREATE UNIQUE INDEX `work_orders_number` ON `work_orders` (`workshop_id`,`number`);--> statement-breakpoint
ALTER TABLE `workshops` ADD `print_details` text;