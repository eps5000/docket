CREATE TABLE `chat_mention_catalogs` (
  `chat_id` text PRIMARY KEY NOT NULL,
  `active_json` text NOT NULL DEFAULT '[]',
  `active_snapshot` text,
  `pending_json` text,
  `pending_snapshot` text,
  `pending_index` integer NOT NULL DEFAULT 0,
  `updated_at` text NOT NULL,
  FOREIGN KEY (`chat_id`) REFERENCES `chats`(`id`) ON UPDATE no action ON DELETE cascade
);
