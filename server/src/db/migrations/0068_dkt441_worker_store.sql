CREATE TABLE `worker_machines` (
  `id` text PRIMARY KEY NOT NULL,
  `project_key` text REFERENCES `projects`(`key`) ON DELETE CASCADE,
  `name` text NOT NULL,
  `kind` text NOT NULL CHECK (`kind` IN ('local','ssh','box')),
  `config_json` text NOT NULL DEFAULT '{}',
  `slots` integer NOT NULL CHECK (`slots` >= 1 AND `slots` <= 100),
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
CREATE INDEX `worker_machines_project_sort` ON `worker_machines` (`project_key`, `sort`);--> statement-breakpoint
CREATE TABLE `worker_settings` (
  `project_key` text PRIMARY KEY NOT NULL REFERENCES `projects`(`key`) ON DELETE CASCADE,
  `started_by` text NOT NULL DEFAULT 'orca' CHECK (`started_by` IN ('orca','docket')),
  `total_workers` integer CHECK (`total_workers` IS NULL OR (`total_workers` >= 1 AND `total_workers` <= 100)),
  `role_agents_json` text NOT NULL DEFAULT '{}',
  `own_starts` text NOT NULL DEFAULT 'over_cap_after_confirm' CHECK (`own_starts` IN ('over_cap_after_confirm','within_caps')),
  `remote_sign_in_json` text NOT NULL DEFAULT '{}',
  `memory_threshold_mb` integer CHECK (`memory_threshold_mb` IS NULL OR `memory_threshold_mb` >= 1),
  `held` integer NOT NULL DEFAULT 0 CHECK (`held` IN (0,1)),
  `version` integer NOT NULL DEFAULT 1,
  `created_at` text NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  `updated_at` text NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);--> statement-breakpoint
INSERT INTO `worker_settings` (`project_key`, `started_by`) SELECT `key`, 'orca' FROM `projects` WHERE `deleted_at` IS NULL;--> statement-breakpoint
CREATE TRIGGER `worker_settings_new_project` AFTER INSERT ON `projects` BEGIN
  INSERT INTO `worker_settings` (`project_key`, `started_by`) VALUES (NEW.`key`, CASE WHEN EXISTS (SELECT 1 FROM `chat_runners`) THEN 'docket' ELSE 'orca' END);
END;--> statement-breakpoint
CREATE TRIGGER `worker_settings_revived_project` AFTER UPDATE OF `deleted_at` ON `projects` WHEN OLD.`deleted_at` IS NOT NULL AND NEW.`deleted_at` IS NULL BEGIN
  INSERT INTO `worker_settings` (`project_key`, `started_by`) VALUES (NEW.`key`, CASE WHEN EXISTS (SELECT 1 FROM `chat_runners`) THEN 'docket' ELSE 'orca' END);
END;--> statement-breakpoint
CREATE TRIGGER `worker_settings_deleted_project` AFTER UPDATE OF `deleted_at` ON `projects` WHEN NEW.`deleted_at` IS NOT NULL BEGIN
  DELETE FROM `worker_settings` WHERE `project_key` = NEW.`key`;
  DELETE FROM `worker_machines` WHERE `project_key` = NEW.`key`;
END;--> statement-breakpoint
CREATE TABLE `worker_epic_holds` (
  `item_id` text PRIMARY KEY NOT NULL REFERENCES `items`(`id`) ON DELETE CASCADE,
  `held` integer NOT NULL DEFAULT 1 CHECK (`held` IN (0,1)),
  `version` integer NOT NULL DEFAULT 1,
  `created_at` text NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  `updated_at` text NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);--> statement-breakpoint
CREATE TABLE `dispatches` (
  `id` text PRIMARY KEY NOT NULL,
  `project_key` text NOT NULL REFERENCES `projects`(`key`) ON DELETE CASCADE,
  `item_id` text NOT NULL REFERENCES `items`(`id`) ON DELETE CASCADE,
  `role` text NOT NULL,
  `run_id` text REFERENCES `runs`(`id`) ON DELETE SET NULL,
  `machine_id` text REFERENCES `worker_machines`(`id`) ON DELETE SET NULL,
  `box_name` text,
  `agent` text,
  `model` text,
  `state` text NOT NULL CHECK (`state` IN ('queued','starting','working','waiting','parked','stalled','ending','ended','lost')),
  `reason` text NOT NULL,
  `brief_document_version_id` text REFERENCES `document_versions`(`id`) ON DELETE SET NULL,
  `requested_by` text NOT NULL,
  `restarts` integer NOT NULL DEFAULT 0,
  `last_output` text,
  `last_output_at` text,
  `last_write_at` text,
  `box_hours` real,
  `cost_usd` real,
  `created_at` text NOT NULL,
  `ended_at` text,
  `end_reason` text,
  `version` integer NOT NULL DEFAULT 1,
  `updated_at` text NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);--> statement-breakpoint
CREATE UNIQUE INDEX `dispatches_one_open_role` ON `dispatches` (`item_id`, `role`) WHERE `state` NOT IN ('ended','lost');--> statement-breakpoint
CREATE INDEX `dispatches_project_state` ON `dispatches` (`project_key`, `state`);--> statement-breakpoint
CREATE TABLE `worker_sessions` (
  `id` text PRIMARY KEY NOT NULL,
  `dispatch_id` text NOT NULL REFERENCES `dispatches`(`id`) ON DELETE CASCADE,
  `agent` text NOT NULL,
  `model` text,
  `acp_session_id` text,
  `started_at` text NOT NULL,
  `ended_at` text,
  `end_reason` text,
  `usage_json` text,
  `version` integer NOT NULL DEFAULT 1,
  `created_at` text NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  `updated_at` text NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);--> statement-breakpoint
CREATE INDEX `worker_sessions_dispatch` ON `worker_sessions` (`dispatch_id`, `started_at`);--> statement-breakpoint
CREATE TABLE `worker_messages` (
  `id` text PRIMARY KEY NOT NULL,
  `dispatch_id` text NOT NULL REFERENCES `dispatches`(`id`) ON DELETE CASCADE,
  `from` text NOT NULL CHECK (`from` IN ('owner','producer','docket')),
  `body` text NOT NULL CHECK (length(cast(`body` AS blob)) <= 32768),
  `state` text NOT NULL CHECK (`state` IN ('queued','delivered')),
  `created_at` text NOT NULL,
  `version` integer NOT NULL DEFAULT 1,
  `updated_at` text NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);--> statement-breakpoint
CREATE INDEX `worker_messages_dispatch` ON `worker_messages` (`dispatch_id`, `created_at`);--> statement-breakpoint
CREATE TABLE `capacity_facts` (
  `id` text PRIMARY KEY NOT NULL,
  `kind` text NOT NULL CHECK (`kind` IN ('github','agent_limit')),
  `key` text NOT NULL,
  `value_json` text NOT NULL,
  `reset_at` text,
  `observed_at` text NOT NULL,
  `version` integer NOT NULL DEFAULT 1,
  `created_at` text NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  `updated_at` text NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (`kind`, `key`)
);
