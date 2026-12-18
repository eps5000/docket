-- DKT-586: storage only. Later DKT-539 tickets fill and read these tables.
CREATE TABLE `usage_slots` (
  `id` text PRIMARY KEY NOT NULL,
  `project_key` text NOT NULL REFERENCES `projects`(`key`) ON DELETE cascade,
  `item_id` text REFERENCES `items`(`id`) ON DELETE set null,
  `session_id` text NOT NULL,
  `quarter_start` text NOT NULL,
  `provider` text NOT NULL,
  `link` text NOT NULL DEFAULT 'unlinked' CHECK (`link` IN ('ticket', 'overhead', 'unlinked')),
  `role` text,
  `responses` integer NOT NULL DEFAULT 0,
  `fresh_input` integer NOT NULL DEFAULT 0,
  `cached_input` integer NOT NULL DEFAULT 0,
  `cache_write` integer NOT NULL DEFAULT 0,
  `output` integer NOT NULL DEFAULT 0,
  `created_at` text NOT NULL,
  `updated_at` text NOT NULL,
  CONSTRAINT `usage_slots_counts` CHECK (`responses` >= 0 AND `fresh_input` >= 0 AND `cached_input` >= 0 AND `cache_write` >= 0 AND `output` >= 0)
);--> statement-breakpoint
CREATE UNIQUE INDEX `usage_slots_session_quarter` ON `usage_slots` (`session_id`, `quarter_start`);--> statement-breakpoint
CREATE INDEX `usage_slots_project_quarter` ON `usage_slots` (`project_key`, `quarter_start`);--> statement-breakpoint
CREATE INDEX `usage_slots_item_quarter` ON `usage_slots` (`item_id`, `quarter_start`);--> statement-breakpoint

-- Only a lowercase SHA-256 code of the random session ID crosses this boundary.
CREATE TABLE `usage_outside` (
  `id` text PRIMARY KEY NOT NULL,
  `session_code` text NOT NULL,
  `quarter_start` text NOT NULL,
  `provider` text NOT NULL,
  `responses` integer NOT NULL DEFAULT 0,
  `fresh_input` integer NOT NULL DEFAULT 0,
  `cached_input` integer NOT NULL DEFAULT 0,
  `cache_write` integer NOT NULL DEFAULT 0,
  `output` integer NOT NULL DEFAULT 0,
  `created_at` text NOT NULL,
  `updated_at` text NOT NULL,
  CONSTRAINT `usage_outside_code` CHECK (length(`session_code`) = 64 AND `session_code` NOT GLOB '*[^0-9a-f]*'),
  CONSTRAINT `usage_outside_counts` CHECK (`responses` >= 0 AND `fresh_input` >= 0 AND `cached_input` >= 0 AND `cache_write` >= 0 AND `output` >= 0)
);--> statement-breakpoint
CREATE UNIQUE INDEX `usage_outside_session_quarter` ON `usage_outside` (`session_code`, `quarter_start`);--> statement-breakpoint
CREATE INDEX `usage_outside_quarter` ON `usage_outside` (`quarter_start`);--> statement-breakpoint

CREATE TABLE `usage_limit_readings` (
  `id` text PRIMARY KEY NOT NULL,
  `provider` text NOT NULL,
  `account_number` integer NOT NULL,
  `window_minutes` integer NOT NULL,
  `reset_at` text NOT NULL,
  `percentage_used` real NOT NULL,
  `source` text NOT NULL,
  `read_at` text NOT NULL,
  `quarter_start` text NOT NULL,
  `created_at` text NOT NULL,
  `updated_at` text NOT NULL,
  CONSTRAINT `usage_limit_readings_range` CHECK (`account_number` > 0 AND `window_minutes` > 0 AND `percentage_used` BETWEEN 0 AND 100)
);--> statement-breakpoint
CREATE UNIQUE INDEX `usage_limit_readings_window_quarter` ON `usage_limit_readings` (`provider`, `account_number`, `window_minutes`, `quarter_start`);--> statement-breakpoint
CREATE INDEX `usage_limit_readings_latest` ON `usage_limit_readings` (`provider`, `account_number`, `read_at`);--> statement-breakpoint

CREATE TABLE `notices` (
  `id` text PRIMARY KEY NOT NULL,
  `project_key` text REFERENCES `projects`(`key`) ON DELETE set null,
  `check_name` text NOT NULL,
  `kind` text NOT NULL CHECK (`kind` IN ('expected', 'unexpected')),
  `subject` text NOT NULL,
  `started_at` text NOT NULL,
  `last_seen_at` text NOT NULL,
  `ended_at` text,
  `last_told_level` integer NOT NULL DEFAULT 0,
  `numbers_json` text NOT NULL DEFAULT '{}',
  `findings_json` text NOT NULL DEFAULT '[]',
  `reason_code` text,
  `bug_item_id` text REFERENCES `items`(`id`) ON DELETE set null,
  `investigation_state` text NOT NULL DEFAULT 'not_needed' CHECK (`investigation_state` IN ('not_needed', 'pending', 'running', 'done', 'failed')),
  `acknowledged_by` text,
  `acknowledged_at` text,
  `useful` integer CHECK (`useful` IS NULL OR `useful` IN (0, 1)),
  `asks_json` text NOT NULL DEFAULT '[]',
  `version` integer NOT NULL DEFAULT 1,
  `created_at` text NOT NULL,
  `updated_at` text NOT NULL,
  CONSTRAINT `notices_json` CHECK (json_valid(`numbers_json`) AND json_valid(`findings_json`) AND json_valid(`asks_json`))
);--> statement-breakpoint
CREATE UNIQUE INDEX `notices_one_open_check` ON `notices` (`check_name`) WHERE `ended_at` IS NULL;--> statement-breakpoint
CREATE INDEX `notices_project_started` ON `notices` (`project_key`, `started_at`);--> statement-breakpoint

CREATE TABLE `notice_sessions` (
  `id` text PRIMARY KEY NOT NULL,
  `notice_id` text NOT NULL REFERENCES `notices`(`id`) ON DELETE cascade,
  `project_key` text REFERENCES `projects`(`key`) ON DELETE set null,
  `session_code` text NOT NULL,
  `asked_at` text NOT NULL,
  `done_at` text,
  `counts_json` text NOT NULL DEFAULT '{}',
  `version` integer NOT NULL DEFAULT 1,
  `created_at` text NOT NULL,
  `updated_at` text NOT NULL,
  CONSTRAINT `notice_sessions_code` CHECK (length(`session_code`) = 64 AND `session_code` NOT GLOB '*[^0-9a-f]*'),
  CONSTRAINT `notice_sessions_counts_json` CHECK (json_valid(`counts_json`))
);--> statement-breakpoint
CREATE UNIQUE INDEX `notice_sessions_notice_code` ON `notice_sessions` (`notice_id`, `session_code`);--> statement-breakpoint
CREATE INDEX `notice_sessions_project` ON `notice_sessions` (`project_key`);
