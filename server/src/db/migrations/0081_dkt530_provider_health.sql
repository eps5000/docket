CREATE TABLE `worker_provider_health` (
  `provider` text PRIMARY KEY NOT NULL,
  `failures` integer NOT NULL CHECK (`failures` >= 0),
  `message` text NOT NULL,
  `last_failure_at` text NOT NULL,
  `version` integer NOT NULL DEFAULT 1,
  `created_at` text NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  `updated_at` text NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);--> statement-breakpoint
ALTER TABLE `dispatches` ADD COLUMN `start_open` integer NOT NULL DEFAULT 0;--> statement-breakpoint
ALTER TABLE `dispatches` ADD COLUMN `box_failures` integer NOT NULL DEFAULT 0;--> statement-breakpoint
ALTER TABLE `dispatches` ADD COLUMN `failed_machine_id` text;--> statement-breakpoint
CREATE INDEX `dispatches_machine_state` ON `dispatches` (`machine_id`,`state`);
