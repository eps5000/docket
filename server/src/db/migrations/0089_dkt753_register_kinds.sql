-- DKT-753: the resource register takes the kinds box and remote_worktree, which alone may wait for
-- their dispatch's run. SQLite changes a CHECK or NOT NULL only by a rebuild: a new table, a copy by
-- named columns, the old one dropped and the new one renamed, every index made again by its name.
-- migrateDb runs it in one transaction with foreign keys off, so the requests on these rows keep
-- theirs, and checks foreign_key_check afterwards. No trigger: Docket binds the run in code.
CREATE TABLE `resource_register_dkt753` (
	`id` text PRIMARY KEY NOT NULL,
	`request_key` text NOT NULL,
	`request_hash` text NOT NULL,
	`kind` text NOT NULL,
	`state` text NOT NULL,
	`custody` text NOT NULL,
	`item_id` text NOT NULL,
	`run_id` text,
	`pending_transfer_key` text,
	`dispatch_id` text,
	`host_id` text NOT NULL,
	`identity_key` text,
	`identity` text,
	`receipt_boundary` text NOT NULL,
	`lease_holder` text NOT NULL,
	`lease_expires_at` text NOT NULL,
	`observed_at` text,
	`observation_source` text,
	`measure_bytes` integer,
	`measure_at` text,
	`hold_reason` text,
	`released_at` text,
	`version` integer DEFAULT 1 NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`item_id`) REFERENCES `items`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`run_id`) REFERENCES `runs`(`id`) ON UPDATE no action ON DELETE restrict,
	CONSTRAINT "resource_register_kind" CHECK("kind" IN ('worktree', 'worker', 'process', 'port', 'container', 'temp_dir', 'dev_server', 'session', 'other', 'box', 'remote_worktree')),
	CONSTRAINT "resource_register_run_kind" CHECK(run_id IS NOT NULL OR kind IN ('box', 'remote_worktree')),
	CONSTRAINT "resource_register_state" CHECK("state" IN ('pending', 'active', 'unknown', 'failed', 'released')),
	CONSTRAINT "resource_register_custody" CHECK("custody" IN ('exact', 'declared', 'held')),
	CONSTRAINT "resource_register_request_len" CHECK(length("request_key") BETWEEN 8 AND 100),
	CONSTRAINT "resource_register_host_len" CHECK(length("host_id") BETWEEN 1 AND 80)
);--> statement-breakpoint
INSERT INTO `resource_register_dkt753` (`id`, `request_key`, `request_hash`, `kind`, `state`, `custody`, `item_id`, `run_id`, `pending_transfer_key`, `dispatch_id`, `host_id`, `identity_key`, `identity`, `receipt_boundary`, `lease_holder`, `lease_expires_at`, `observed_at`, `observation_source`, `measure_bytes`, `measure_at`, `hold_reason`, `released_at`, `version`, `created_at`, `updated_at`)
SELECT `id`, `request_key`, `request_hash`, `kind`, `state`, `custody`, `item_id`, `run_id`, `pending_transfer_key`, `dispatch_id`, `host_id`, `identity_key`, `identity`, `receipt_boundary`, `lease_holder`, `lease_expires_at`, `observed_at`, `observation_source`, `measure_bytes`, `measure_at`, `hold_reason`, `released_at`, `version`, `created_at`, `updated_at` FROM `resource_register`;--> statement-breakpoint
DROP TABLE `resource_register`;--> statement-breakpoint
ALTER TABLE `resource_register_dkt753` RENAME TO `resource_register`;--> statement-breakpoint
CREATE UNIQUE INDEX `resource_register_request` ON `resource_register` (`request_key`);--> statement-breakpoint
CREATE UNIQUE INDEX `resource_register_identity` ON `resource_register` (`identity_key`);--> statement-breakpoint
CREATE INDEX `resource_register_item` ON `resource_register` (`item_id`);--> statement-breakpoint
CREATE INDEX `resource_register_run` ON `resource_register` (`run_id`);--> statement-breakpoint
CREATE INDEX `resource_register_dispatch` ON `resource_register` (`dispatch_id`);
