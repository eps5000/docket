ALTER TABLE `chat_turns` ADD `output_sequence` integer NOT NULL DEFAULT 0;--> statement-breakpoint
ALTER TABLE `chat_turns` ADD `output_hash` text;--> statement-breakpoint
ALTER TABLE `chat_turns` ADD `lease_token_hash` text;--> statement-breakpoint
ALTER TABLE `chat_turns` ADD `output_last_at` text;--> statement-breakpoint
ALTER TABLE `chat_turns` ADD `retry_count` integer NOT NULL DEFAULT 0;--> statement-breakpoint
ALTER TABLE `chat_turns` ADD `retry_of` text REFERENCES `chat_turns`(`id`) ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE `chat_turns` ADD `outcome` text;--> statement-breakpoint
ALTER TABLE `chat_turns` ADD `reset_at` text;--> statement-breakpoint
CREATE UNIQUE INDEX `chat_turns_one_running` ON `chat_turns` (`chat_id`) WHERE `state` = 'running';--> statement-breakpoint
CREATE TABLE `chat_settings` (
  `project_key` text PRIMARY KEY NOT NULL REFERENCES `projects`(`key`) ON DELETE CASCADE,
  `agent` text,
  `model` text,
  `fallback_json` text NOT NULL DEFAULT '[]',
  `access` text NOT NULL DEFAULT 'full' CHECK (`access` IN ('full','read_docket')),
  `wakes_per_hour` integer NOT NULL DEFAULT 6,
  `version` integer NOT NULL DEFAULT 1,
  `created_at` text NOT NULL,
  `updated_at` text NOT NULL
);--> statement-breakpoint
CREATE TABLE `chat_runners` (
  `id` text PRIMARY KEY NOT NULL,
  `runner_version` text NOT NULL,
  `agents_json` text NOT NULL,
  `last_seen_at` text NOT NULL,
  `created_at` text NOT NULL,
  `updated_at` text NOT NULL
);--> statement-breakpoint
CREATE TRIGGER `chat_settings_project_deleted` AFTER UPDATE OF `deleted_at` ON `projects`
WHEN NEW.`deleted_at` IS NOT NULL
BEGIN DELETE FROM `chat_settings` WHERE `project_key` = NEW.`key`; END;
