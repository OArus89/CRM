CREATE TABLE `devices` (
	`id` text PRIMARY KEY NOT NULL,
	`workshop_id` text NOT NULL,
	`kind` text NOT NULL,
	`name` text NOT NULL,
	`credential_hash` text NOT NULL,
	`last_seen_at` integer,
	`revoked_at` integer,
	`version` integer DEFAULT 1 NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`workshop_id`) REFERENCES `workshops`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "devices_kind" CHECK(kind IN ('pc', 'phone'))
) STRICT;
--> statement-breakpoint
CREATE UNIQUE INDEX `devices_workshop_id` ON `devices` (`workshop_id`,`id`);--> statement-breakpoint
CREATE UNIQUE INDEX `devices_credential_hash` ON `devices` (`credential_hash`);--> statement-breakpoint
CREATE TABLE `permission_set_permissions` (
	`workshop_id` text NOT NULL,
	`permission_set_id` text NOT NULL,
	`permission` text NOT NULL,
	PRIMARY KEY(`permission_set_id`, `permission`),
	FOREIGN KEY (`workshop_id`,`permission_set_id`) REFERENCES `permission_sets`(`workshop_id`,`id`) ON UPDATE no action ON DELETE no action
) STRICT;
--> statement-breakpoint
CREATE TABLE `permission_sets` (
	`id` text PRIMARY KEY NOT NULL,
	`workshop_id` text NOT NULL,
	`preset` text,
	`name` text,
	`version` integer DEFAULT 1 NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`workshop_id`) REFERENCES `workshops`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "permission_sets_preset_or_name" CHECK((preset IS NULL) <> (name IS NULL))
) STRICT;
--> statement-breakpoint
CREATE UNIQUE INDEX `permission_sets_workshop_id` ON `permission_sets` (`workshop_id`,`id`);--> statement-breakpoint
CREATE UNIQUE INDEX `permission_sets_preset` ON `permission_sets` (`workshop_id`,`preset`);--> statement-breakpoint
CREATE UNIQUE INDEX `permission_sets_name` ON `permission_sets` (`workshop_id`,`name`);--> statement-breakpoint
CREATE TABLE `sessions` (
	`id` text PRIMARY KEY NOT NULL,
	`workshop_id` text NOT NULL,
	`user_id` text NOT NULL,
	`device_id` text NOT NULL,
	`token_hash` text NOT NULL,
	`created_at` integer NOT NULL,
	`last_seen_at` integer NOT NULL,
	`expires_at` integer NOT NULL,
	`ended_at` integer,
	FOREIGN KEY (`workshop_id`,`user_id`) REFERENCES `users`(`workshop_id`,`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`workshop_id`,`device_id`) REFERENCES `devices`(`workshop_id`,`id`) ON UPDATE no action ON DELETE no action
) STRICT;
--> statement-breakpoint
CREATE INDEX `sessions_user` ON `sessions` (`user_id`);--> statement-breakpoint
CREATE INDEX `sessions_device` ON `sessions` (`device_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `sessions_token_hash` ON `sessions` (`token_hash`);--> statement-breakpoint
CREATE TABLE `user_permission_sets` (
	`workshop_id` text NOT NULL,
	`user_id` text NOT NULL,
	`permission_set_id` text NOT NULL,
	PRIMARY KEY(`user_id`, `permission_set_id`),
	FOREIGN KEY (`workshop_id`,`user_id`) REFERENCES `users`(`workshop_id`,`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`workshop_id`,`permission_set_id`) REFERENCES `permission_sets`(`workshop_id`,`id`) ON UPDATE no action ON DELETE no action
) STRICT;
--> statement-breakpoint
CREATE INDEX `user_permission_sets_set` ON `user_permission_sets` (`permission_set_id`);--> statement-breakpoint
CREATE TABLE `users` (
	`id` text PRIMARY KEY NOT NULL,
	`workshop_id` text NOT NULL,
	`login` text NOT NULL,
	`display_name` text NOT NULL,
	`password_hash` text NOT NULL,
	`status` text DEFAULT 'active' NOT NULL,
	`version` integer DEFAULT 1 NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`workshop_id`) REFERENCES `workshops`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "users_status" CHECK(status IN ('active', 'deactivated'))
) STRICT;
--> statement-breakpoint
CREATE UNIQUE INDEX `users_workshop_id` ON `users` (`workshop_id`,`id`);--> statement-breakpoint
CREATE UNIQUE INDEX `users_login` ON `users` (`workshop_id`,`login`);