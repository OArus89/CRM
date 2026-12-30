CREATE TABLE `audit_log` (
	`id` text PRIMARY KEY NOT NULL,
	`workshop_id` text NOT NULL,
	`at` integer NOT NULL,
	`actor_id` text,
	`device_id` text,
	`action` text NOT NULL,
	`entity_type` text NOT NULL,
	`entity_id` text NOT NULL,
	`changes` text,
	FOREIGN KEY (`workshop_id`) REFERENCES `workshops`(`id`) ON UPDATE no action ON DELETE no action
) STRICT;
--> statement-breakpoint
CREATE INDEX `audit_log_entity` ON `audit_log` (`workshop_id`,`entity_type`,`entity_id`,`at`);--> statement-breakpoint
CREATE INDEX `audit_log_at` ON `audit_log` (`workshop_id`,`at`);--> statement-breakpoint
CREATE TABLE `operations` (
	`workshop_id` text NOT NULL,
	`key` text NOT NULL,
	`device_id` text,
	`operation` text NOT NULL,
	`request_hash` text NOT NULL,
	`result` text NOT NULL,
	`created_at` integer NOT NULL,
	PRIMARY KEY(`workshop_id`, `key`),
	FOREIGN KEY (`workshop_id`) REFERENCES `workshops`(`id`) ON UPDATE no action ON DELETE no action
) STRICT;
--> statement-breakpoint
CREATE TABLE `workshops` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`timezone` text NOT NULL,
	`currency` text NOT NULL,
	`version` integer DEFAULT 1 NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	CONSTRAINT "workshops_currency" CHECK(currency GLOB '[A-Z][A-Z][A-Z]')
) STRICT;
