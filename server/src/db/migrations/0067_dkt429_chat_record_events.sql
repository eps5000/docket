CREATE TABLE `chat_record_events` (
  `chat_id` text NOT NULL REFERENCES `chats`(`id`) ON DELETE CASCADE,
  `turn_id` text NOT NULL REFERENCES `chat_turns`(`id`) ON DELETE CASCADE,
  `record_kind` text NOT NULL,
  `record_id` text NOT NULL,
  `event_seq` integer NOT NULL REFERENCES `events`(`seq`) ON DELETE CASCADE,
  PRIMARY KEY (`turn_id`, `record_kind`, `record_id`)
);--> statement-breakpoint
CREATE INDEX `chat_record_events_chat_seq` ON `chat_record_events` (`chat_id`, `event_seq`);
