ALTER TABLE `chat_settings` ADD `custom_agents_json` text NOT NULL DEFAULT '[]';--> statement-breakpoint
ALTER TABLE `chat_settings` ADD `on_usage_limit` text NOT NULL DEFAULT 'next' CHECK (`on_usage_limit` IN ('next','wait'));--> statement-breakpoint
ALTER TABLE `chat_turns` ADD `agent_session_id` text;
