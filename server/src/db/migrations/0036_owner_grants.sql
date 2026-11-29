CREATE TABLE `owner_grant_uses` (
	`id` text PRIMARY KEY NOT NULL,
	`grant_id` text NOT NULL,
	`run_id` text NOT NULL,
	`idempotency_key` text NOT NULL,
	`operation` text NOT NULL,
	`target` text NOT NULL,
	`environment` text NOT NULL,
	`role` text NOT NULL,
	`status` text DEFAULT 'reserved' NOT NULL,
	`lease_expires_at` text NOT NULL,
	`receipt` text,
	`version` integer DEFAULT 1 NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`grant_id`) REFERENCES `owner_grants`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`run_id`) REFERENCES `runs`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `owner_grant_uses_idempotency` ON `owner_grant_uses` (`grant_id`,`idempotency_key`);--> statement-breakpoint
CREATE INDEX `owner_grant_uses_status` ON `owner_grant_uses` (`grant_id`,`status`);--> statement-breakpoint
CREATE TABLE `owner_grants` (
	`id` text PRIMARY KEY NOT NULL,
	`project_key` text NOT NULL,
	`scope_kind` text NOT NULL,
	`scope_id` text,
	`descendants` text DEFAULT '[]' NOT NULL,
	`source_event_seq` integer NOT NULL,
	`source_version` integer NOT NULL,
	`source_ref` text NOT NULL,
	`source_kind` text NOT NULL,
	`operation` text NOT NULL,
	`target` text NOT NULL,
	`environment` text NOT NULL,
	`role` text NOT NULL,
	`required_outcome` text NOT NULL,
	`red_lines` text DEFAULT '[]' NOT NULL,
	`delegated_choices` text DEFAULT '[]' NOT NULL,
	`owner_only_choices` text DEFAULT '[]' NOT NULL,
	`max_uses` integer NOT NULL,
	`expires_at` text NOT NULL,
	`status` text DEFAULT 'active' NOT NULL,
	`supersedes_id` text,
	`confirmed_at` text NOT NULL,
	`version` integer DEFAULT 1 NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`project_key`) REFERENCES `projects`(`key`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "owner_grants_uses" CHECK("owner_grants"."max_uses" > 0)
);
--> statement-breakpoint
CREATE INDEX `owner_grants_scope` ON `owner_grants` (`project_key`,`scope_kind`,`scope_id`,`status`);--> statement-breakpoint
CREATE UNIQUE INDEX `owner_grants_source` ON `owner_grants` (`source_event_seq`,`operation`,`target`,`environment`,`role`);--> statement-breakpoint
CREATE TABLE `question_relays` (
	`id` text PRIMARY KEY NOT NULL,
	`question_id` text NOT NULL,
	`coordinator` text NOT NULL,
	`state` text DEFAULT 'pending' NOT NULL,
	`attempt_count` integer DEFAULT 0 NOT NULL,
	`acknowledged_at` text,
	`version` integer DEFAULT 1 NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`question_id`) REFERENCES `questions`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `question_relays_question_coordinator` ON `question_relays` (`question_id`,`coordinator`);