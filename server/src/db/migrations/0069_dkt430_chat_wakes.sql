CREATE TABLE `chat_wakes` (
  `id` text PRIMARY KEY NOT NULL,
  `chat_id` text NOT NULL REFERENCES `chats`(`id`) ON DELETE CASCADE,
  `event_cursor` integer NOT NULL UNIQUE,
  `source_key` text UNIQUE,
  `reason` text NOT NULL,
  `event_type` text NOT NULL,
  `at` text NOT NULL,
  `turn_id` text REFERENCES `chat_turns`(`id`) ON DELETE SET NULL,
  `queued_at` text,
  `launched` integer NOT NULL DEFAULT 0,
  `version` integer NOT NULL DEFAULT 1
);--> statement-breakpoint
CREATE INDEX `chat_wakes_pending` ON `chat_wakes` (`chat_id`,`turn_id`,`at`);--> statement-breakpoint
CREATE INDEX `chat_wakes_hour` ON `chat_wakes` (`chat_id`,`queued_at`);
