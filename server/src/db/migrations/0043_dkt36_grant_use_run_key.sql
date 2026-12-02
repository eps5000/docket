DROP INDEX `owner_grant_uses_idempotency`;--> statement-breakpoint
CREATE UNIQUE INDEX `owner_grant_uses_run_idempotency` ON `owner_grant_uses` (`run_id`,`idempotency_key`);--> statement-breakpoint
ALTER TABLE `questions` ADD `asking_session_id` text;--> statement-breakpoint
ALTER TABLE `questions` ADD `asking_client` text;--> statement-breakpoint
ALTER TABLE `questions` ADD `successor_session_id` text;--> statement-breakpoint
ALTER TABLE `questions` ADD `successor_client` text;--> statement-breakpoint
ALTER TABLE `questions` ADD `successor_reviewed_at` text;