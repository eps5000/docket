CREATE TABLE `workflow_meta` (`key` text PRIMARY KEY NOT NULL, `value` text NOT NULL);--> statement-breakpoint
INSERT INTO `workflow_meta` (`key`, `value`) SELECT 'golive_seq', CAST(coalesce(max(`seq`), 0) AS text) FROM `events`;--> statement-breakpoint
CREATE TABLE `workflow_grandfathered` (`epic_id` text PRIMARY KEY NOT NULL REFERENCES `items`(`id`) ON DELETE CASCADE);--> statement-breakpoint
INSERT INTO `workflow_grandfathered` (`epic_id`) SELECT `id` FROM `items` WHERE `type` = 'Epic' AND `status` IN ('ready', 'progress', 'review', 'done');
--> statement-breakpoint
CREATE TABLE `workflow_shadow_mismatches` (`item_id` text PRIMARY KEY NOT NULL REFERENCES `items`(`id`) ON DELETE CASCADE, `project_key` text NOT NULL, `field` text NOT NULL, `legacy` text NOT NULL, `engine` text NOT NULL, `observed_at` text NOT NULL);--> statement-breakpoint
CREATE INDEX `workflow_shadow_project` ON `workflow_shadow_mismatches` (`project_key`, `item_id`);
