CREATE TABLE `scope_results` (
	`id` text PRIMARY KEY NOT NULL,
	`item_id` text NOT NULL,
	`result` text NOT NULL,
	`reasons_json` text NOT NULL,
	`label` text NOT NULL,
	`checker_session` text,
	`item_version` integer NOT NULL,
	`note_event_seq` integer,
	`owner_choice` text,
	`owner_decision_id` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`item_id`) REFERENCES `items`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "scope_results_result" CHECK("result" IN ('pass', 'fail')),
	CONSTRAINT "scope_results_item_version" CHECK("item_version" >= 1)
);
--> statement-breakpoint
CREATE INDEX `scope_results_item_seq` ON `scope_results` (`item_id`,`note_event_seq`);--> statement-breakpoint
ALTER TABLE `questions` ADD `mid_epic_cause` text;