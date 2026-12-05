INSERT INTO `workflow_meta` (`key`, `value`) SELECT 'planning_approval_cutover_seq', CAST(coalesce(max(`seq`), 0) AS text) FROM `events`;
--> statement-breakpoint
CREATE TABLE `planning_approval_legacy_epics` (`epic_id` text PRIMARY KEY NOT NULL REFERENCES `items`(`id`) ON DELETE CASCADE);
--> statement-breakpoint
INSERT INTO `planning_approval_legacy_epics` (`epic_id`) SELECT `id` FROM `items` WHERE `type` = 'Epic' AND `status` <> 'inbox';
--> statement-breakpoint
CREATE TABLE `planning_approvals` (
	`id` text PRIMARY KEY NOT NULL,
	`epic_id` text NOT NULL,
	`kind` text NOT NULL,
	`question_id` text,
	`documents_json` text NOT NULL,
	`decision_id` text,
	`approved_at` text,
	`invalidated_at` text,
	`invalidated_reason` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`epic_id`) REFERENCES `items`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`question_id`) REFERENCES `questions`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`decision_id`) REFERENCES `decision_records`(`id`) ON UPDATE no action ON DELETE set null,
	CONSTRAINT "planning_approvals_kind" CHECK("kind" IN ('outcomes', 'set')),
	CONSTRAINT "planning_approvals_documents" CHECK(json_valid("documents_json") AND json_type("documents_json") = 'array')
);
--> statement-breakpoint
CREATE INDEX `planning_approvals_epic_kind_current` ON `planning_approvals` (`epic_id`,`kind`,`invalidated_at`);--> statement-breakpoint
CREATE INDEX `planning_approvals_latest_kind` ON `planning_approvals` (`epic_id`,`kind`,`created_at`,`id`);--> statement-breakpoint
CREATE INDEX `planning_approvals_latest_approved_set` ON `planning_approvals` (`epic_id`,`created_at`,`id`) WHERE kind = 'set' AND approved_at IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `planning_approvals_question` ON `planning_approvals` (`question_id`);
