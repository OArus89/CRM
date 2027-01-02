CREATE TABLE `services` (
	`id` text PRIMARY KEY NOT NULL,
	`workshop_id` text NOT NULL,
	`name` text NOT NULL,
	`name_key` text NOT NULL,
	`category` text,
	`category_key` text DEFAULT '' NOT NULL,
	`description` text,
	`price` integer NOT NULL,
	`unit` text NOT NULL,
	`archived_at` integer,
	`version` integer DEFAULT 1 NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`workshop_id`) REFERENCES `workshops`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "services_name" CHECK(name <> ''),
	CONSTRAINT "services_price" CHECK(price >= 0),
	CONSTRAINT "services_category" CHECK((category IS NULL) = (category_key = ''))
) STRICT;
--> statement-breakpoint
CREATE INDEX `services_name_key` ON `services` (`workshop_id`,`name_key`,`id`);--> statement-breakpoint
CREATE UNIQUE INDEX `services_active_name` ON `services` (`workshop_id`,`category_key`,`name_key`) WHERE archived_at IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `services_workshop_id` ON `services` (`workshop_id`,`id`);