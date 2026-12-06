ALTER TABLE `artifacts` ADD `run_id` text REFERENCES `runs`(`id`) ON DELETE SET NULL;--> statement-breakpoint
CREATE INDEX `artifacts_reported_pr` ON `artifacts` (`item_id`,`kind`,`created_at` DESC,`id` DESC) WHERE `run_id` IS NOT NULL;
