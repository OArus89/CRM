CREATE TABLE `clients` (
	`id` text PRIMARY KEY NOT NULL,
	`workshop_id` text NOT NULL,
	`type` text NOT NULL,
	`name` text NOT NULL,
	`name_key` text NOT NULL,
	`phone` text,
	`phone_key` text,
	`contacts` text,
	`email` text,
	`address` text,
	`notes` text,
	`archived_at` integer,
	`version` integer DEFAULT 1 NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`workshop_id`) REFERENCES `workshops`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "clients_type" CHECK(type IN ('individual', 'organization')),
	CONSTRAINT "clients_name" CHECK(name <> '')
) STRICT;
--> statement-breakpoint
CREATE INDEX `clients_name_key` ON `clients` (`workshop_id`,`name_key`,`id`);--> statement-breakpoint
CREATE INDEX `clients_phone_key` ON `clients` (`workshop_id`,`phone_key`);--> statement-breakpoint
CREATE UNIQUE INDEX `clients_workshop_id` ON `clients` (`workshop_id`,`id`);--> statement-breakpoint
CREATE TABLE `vehicle_readings` (
	`id` text PRIMARY KEY NOT NULL,
	`workshop_id` text NOT NULL,
	`vehicle_id` text NOT NULL,
	`type` text NOT NULL,
	`value` integer NOT NULL,
	`unit` text NOT NULL,
	`taken_on` text NOT NULL,
	`source_type` text NOT NULL,
	`source_id` text,
	`reason` text,
	`author_id` text NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`workshop_id`) REFERENCES `workshops`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`workshop_id`,`vehicle_id`) REFERENCES `vehicles`(`workshop_id`,`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`workshop_id`,`author_id`) REFERENCES `users`(`workshop_id`,`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "vehicle_readings_unit" CHECK((type = 'mileage' AND unit IN ('km', 'mi')) OR (type = 'engine_hours' AND unit = 'h')),
	CONSTRAINT "vehicle_readings_value" CHECK(value >= 0),
	CONSTRAINT "vehicle_readings_taken_on" CHECK(taken_on GLOB '[0-9][0-9][0-9][0-9]-[01][0-9]-[0-3][0-9]')
) STRICT;
--> statement-breakpoint
CREATE INDEX `vehicle_readings_history` ON `vehicle_readings` (`workshop_id`,`vehicle_id`,`type`,`taken_on`,`created_at`);--> statement-breakpoint
CREATE TABLE `vehicles` (
	`id` text PRIMARY KEY NOT NULL,
	`workshop_id` text NOT NULL,
	`client_id` text NOT NULL,
	`category` text NOT NULL,
	`make` text,
	`model` text,
	`title_key` text NOT NULL,
	`year` integer,
	`vin` text,
	`vin_key` text,
	`registration` text,
	`registration_key` text,
	`engine_cc` integer,
	`color` text,
	`mileage_unit` text DEFAULT 'km' NOT NULL,
	`notes` text,
	`archived_at` integer,
	`version` integer DEFAULT 1 NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`workshop_id`) REFERENCES `workshops`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`workshop_id`,`client_id`) REFERENCES `clients`(`workshop_id`,`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "vehicles_mileage_unit" CHECK(mileage_unit IN ('km', 'mi'))
) STRICT;
--> statement-breakpoint
CREATE INDEX `vehicles_client` ON `vehicles` (`workshop_id`,`client_id`);--> statement-breakpoint
CREATE INDEX `vehicles_title_key` ON `vehicles` (`workshop_id`,`title_key`,`id`);--> statement-breakpoint
CREATE INDEX `vehicles_vin_key` ON `vehicles` (`workshop_id`,`vin_key`);--> statement-breakpoint
CREATE INDEX `vehicles_registration_key` ON `vehicles` (`workshop_id`,`registration_key`);--> statement-breakpoint
CREATE UNIQUE INDEX `vehicles_workshop_id` ON `vehicles` (`workshop_id`,`id`);