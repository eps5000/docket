CREATE TABLE `release_promotions` (
	`id` text PRIMARY KEY NOT NULL,
	`epic_id` text NOT NULL,
	`project_key` text NOT NULL,
	`accept_decision_id` text NOT NULL,
	`state` text NOT NULL,
	`step` text,
	`log_tail` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`epic_id`) REFERENCES `items`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`project_key`) REFERENCES `projects`(`key`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`accept_decision_id`) REFERENCES `review_decisions`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "release_promotions_state" CHECK("state" IN ('running', 'promoted', 'failed', 'passed'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `release_promotions_accept` ON `release_promotions` (`epic_id`,`accept_decision_id`);--> statement-breakpoint
CREATE INDEX `release_promotions_state_project` ON `release_promotions` (`state`,`project_key`,`epic_id`);