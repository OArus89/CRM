CREATE TABLE `pairing_codes` (
	`id` text PRIMARY KEY NOT NULL,
	`workshop_id` text NOT NULL,
	`kind` text NOT NULL,
	`code_hash` text NOT NULL,
	`created_by` text NOT NULL,
	`issuing_device_id` text NOT NULL,
	`created_at` integer NOT NULL,
	`expires_at` integer NOT NULL,
	`used_at` integer,
	`device_id` text,
	FOREIGN KEY (`workshop_id`) REFERENCES `workshops`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`workshop_id`,`created_by`) REFERENCES `users`(`workshop_id`,`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`workshop_id`,`issuing_device_id`) REFERENCES `devices`(`workshop_id`,`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`workshop_id`,`device_id`) REFERENCES `devices`(`workshop_id`,`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "pairing_codes_kind" CHECK(kind IN ('pc', 'phone'))
) STRICT;
--> statement-breakpoint
CREATE INDEX `pairing_codes_code_hash` ON `pairing_codes` (`code_hash`);--> statement-breakpoint
CREATE INDEX `pairing_codes_created_by` ON `pairing_codes` (`created_by`);--> statement-breakpoint
CREATE INDEX `pairing_codes_issuing_device` ON `pairing_codes` (`issuing_device_id`);