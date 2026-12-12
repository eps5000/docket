ALTER TABLE `chats` ADD `last_read_message_id` text;--> statement-breakpoint
UPDATE `chats` SET `last_read_message_id` = (
  SELECT `id` FROM `chat_messages`
  WHERE `chat_id` = `chats`.`id` AND `author` = 'agent'
  ORDER BY `created_at` DESC, `id` DESC LIMIT 1
);
