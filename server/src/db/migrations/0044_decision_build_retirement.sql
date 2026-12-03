PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_decision_records` (
	`id` text PRIMARY KEY NOT NULL,
	`project_key` text NOT NULL,
	`scope_kind` text NOT NULL,
	`scope_id` text,
	`title` text NOT NULL,
	`decision_md` text NOT NULL,
	`rationale_md` text,
	`authority` text NOT NULL,
	`author` text NOT NULL,
	`status` text DEFAULT 'active' NOT NULL,
	`supersedes_id` text,
	`building_ticket_id` text,
	`build_kind` text,
	`confirmed_at` text,
	`acknowledged_at` text,
	`review_grouped` integer DEFAULT false NOT NULL,
	`pauses_project` integer DEFAULT false NOT NULL,
	`pause_lifted_at` text,
	`provenance` text,
	`relayed_from` text,
	`version` integer DEFAULT 1 NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`project_key`) REFERENCES `projects`(`key`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`supersedes_id`) REFERENCES `decision_records`(`id`) ON UPDATE no action ON DELETE set null,
	CONSTRAINT "decision_records_scope_kind" CHECK("scope_kind" IN ('project', 'epic', 'label', 'item')),
	CONSTRAINT "decision_records_authority" CHECK("authority" IN ('owner', 'agent')),
	CONSTRAINT "decision_records_status" CHECK("status" IN ('active', 'superseded', 'withdrawn')),
	CONSTRAINT "decision_records_build_kind" CHECK("build_kind" IS NULL OR "build_kind" IN ('code', 'agent_file')),
	CONSTRAINT "decision_records_title" CHECK(length("title") BETWEEN 1 AND 120),
	CONSTRAINT "decision_records_decision_md" CHECK(length("decision_md") BETWEEN 1 AND 4000),
	CONSTRAINT "decision_records_scope_id" CHECK(("scope_kind" = 'project') = ("scope_id" IS NULL)),
	CONSTRAINT "decision_records_provenance" CHECK("provenance" IS NULL OR "provenance" IN ('agent', 'relayed')),
	CONSTRAINT "decision_records_relayed_from" CHECK(("relayed_from" IS NOT NULL) = ("provenance" IS 'relayed') AND ("relayed_from" IS NULL OR length("relayed_from") BETWEEN 1 AND 200))
);
--> statement-breakpoint
INSERT INTO `__new_decision_records`("id", "project_key", "scope_kind", "scope_id", "title", "decision_md", "rationale_md", "authority", "author", "status", "supersedes_id", "building_ticket_id", "build_kind", "confirmed_at", "acknowledged_at", "review_grouped", "pauses_project", "pause_lifted_at", "provenance", "relayed_from", "version", "created_at", "updated_at") SELECT "id", "project_key", "scope_kind", "scope_id", "title", "decision_md", "rationale_md", "authority", "author", "status", "supersedes_id", NULL, NULL, "confirmed_at", "acknowledged_at", "review_grouped", "pauses_project", "pause_lifted_at", "provenance", "relayed_from", "version", "created_at", "updated_at" FROM `decision_records`;--> statement-breakpoint
DROP TABLE `decision_records`;--> statement-breakpoint
ALTER TABLE `__new_decision_records` RENAME TO `decision_records`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE INDEX `decision_records_scope` ON `decision_records` (`project_key`,`scope_kind`,`scope_id`);--> statement-breakpoint
CREATE INDEX `decision_records_pause` ON `decision_records` (`project_key`,`status`) WHERE "pauses_project" = 1;--> statement-breakpoint
ALTER TABLE `github_prs` ADD `merged_sha` text;