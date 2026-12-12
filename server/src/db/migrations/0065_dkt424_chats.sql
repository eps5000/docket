CREATE TABLE `chats` (
  `id` text PRIMARY KEY NOT NULL,
  `project_key` text NOT NULL REFERENCES `projects`(`key`) ON DELETE CASCADE,
  `scope` text NOT NULL CHECK (`scope` IN ('advisor','epic')),
  `item_id` text REFERENCES `items`(`id`) ON DELETE CASCADE,
  `role` text NOT NULL,
  `agent` text,
  `model` text,
  `agent_session_id` text,
  `session_agent` text,
  `status` text NOT NULL DEFAULT 'idle',
  `totals_json` text NOT NULL DEFAULT '{}',
  `version` integer NOT NULL DEFAULT 1,
  `created_at` text NOT NULL,
  `updated_at` text NOT NULL,
  CHECK ((`scope` = 'advisor' AND `item_id` IS NULL) OR (`scope` = 'epic' AND `item_id` IS NOT NULL))
);--> statement-breakpoint
CREATE UNIQUE INDEX `chats_advisor_once` ON `chats` (`project_key`) WHERE `scope` = 'advisor';--> statement-breakpoint
CREATE UNIQUE INDEX `chats_epic_once` ON `chats` (`item_id`) WHERE `scope` = 'epic';--> statement-breakpoint
CREATE TABLE `chat_turns` (
  `id` text PRIMARY KEY NOT NULL,
  `chat_id` text NOT NULL REFERENCES `chats`(`id`) ON DELETE CASCADE,
  `trigger_json` text NOT NULL,
  `agent` text,
  `model` text,
  `state` text NOT NULL CHECK (`state` IN ('queued','running','done','failed','interrupted','waiting')),
  `wait_reason` text,
  `lease_until` text,
  `mcp_session_id` text,
  `usage_json` text,
  `cost_usd` real,
  `started_at` text,
  `ended_at` text,
  `version` integer NOT NULL DEFAULT 1
);--> statement-breakpoint
CREATE UNIQUE INDEX `chat_turns_one_queued` ON `chat_turns` (`chat_id`) WHERE `state` = 'queued';--> statement-breakpoint
CREATE INDEX `chat_turns_chat_state` ON `chat_turns` (`chat_id`, `state`);--> statement-breakpoint
CREATE TABLE `chat_messages` (
  `id` text PRIMARY KEY NOT NULL,
  `chat_id` text NOT NULL REFERENCES `chats`(`id`) ON DELETE CASCADE,
  `author` text NOT NULL CHECK (`author` IN ('owner','agent','docket')),
  `turn_id` text REFERENCES `chat_turns`(`id`) ON DELETE SET NULL,
  `kind` text NOT NULL CHECK (`kind` IN ('text','card','line')),
  `body` text NOT NULL CHECK (length(cast(`body` AS blob)) <= 32768),
  `ref_json` text,
  `created_at` text NOT NULL
);--> statement-breakpoint
CREATE INDEX `chat_messages_page` ON `chat_messages` (`chat_id`, `created_at`, `id`);--> statement-breakpoint
CREATE INDEX `chat_messages_turn` ON `chat_messages` (`turn_id`);
