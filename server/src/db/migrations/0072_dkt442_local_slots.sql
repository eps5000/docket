CREATE TABLE `worker_machines_dkt442` (
  `id` text PRIMARY KEY NOT NULL,
  `project_key` text REFERENCES `projects`(`key`) ON DELETE CASCADE,
  `name` text NOT NULL,
  `kind` text NOT NULL CHECK (`kind` IN ('local','ssh','box')),
  `config_json` text NOT NULL DEFAULT '{}',
  `slots` integer CHECK (`slots` IS NULL OR (`slots` >= 1 AND `slots` <= 100)),
  `sort` integer NOT NULL CHECK (`sort` >= 0),
  `hourly_price_usd` real CHECK (`hourly_price_usd` IS NULL OR `hourly_price_usd` >= 0),
  `weekly_cap_usd` real CHECK (`weekly_cap_usd` IS NULL OR `weekly_cap_usd` >= 0),
  `state` text NOT NULL DEFAULT 'unknown',
  `facts_json` text NOT NULL DEFAULT '{}',
  `last_seen` text,
  `version` integer NOT NULL DEFAULT 1,
  `created_at` text NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  `updated_at` text NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);--> statement-breakpoint
INSERT INTO `worker_machines_dkt442` SELECT * FROM `worker_machines`;--> statement-breakpoint
CREATE TEMP TABLE `dkt442_dispatch_machines` AS SELECT `id`, `machine_id` FROM `dispatches` WHERE `machine_id` IS NOT NULL;--> statement-breakpoint
DROP TRIGGER `worker_settings_deleted_project`;--> statement-breakpoint
DROP TABLE `worker_machines`;--> statement-breakpoint
ALTER TABLE `worker_machines_dkt442` RENAME TO `worker_machines`;--> statement-breakpoint
CREATE INDEX `worker_machines_project_sort` ON `worker_machines` (`project_key`, `sort`);--> statement-breakpoint
UPDATE `dispatches` SET `machine_id` = (SELECT `machine_id` FROM `dkt442_dispatch_machines` WHERE `dkt442_dispatch_machines`.`id` = `dispatches`.`id`) WHERE `id` IN (SELECT `id` FROM `dkt442_dispatch_machines`);--> statement-breakpoint
DROP TABLE `dkt442_dispatch_machines`;--> statement-breakpoint
CREATE TRIGGER `worker_settings_deleted_project` AFTER UPDATE OF `deleted_at` ON `projects` WHEN NEW.`deleted_at` IS NOT NULL BEGIN
  DELETE FROM `worker_settings` WHERE `project_key` = NEW.`key`;
  DELETE FROM `worker_machines` WHERE `project_key` = NEW.`key`;
END;
