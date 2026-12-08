-- DKT-308: widen only the shared-part kind check. Historical keys, paths and
-- declarations stay stored as written. migrateDb disables foreign keys for
-- table rebuilds and checks every reference before restoring them.
CREATE TABLE `__new_shared_parts` (
	`id` text PRIMARY KEY NOT NULL,
	`project_key` text NOT NULL,
	`key` text NOT NULL,
	`kind` text NOT NULL,
	`paths` text DEFAULT '[]' NOT NULL,
	`single_writer` integer DEFAULT false NOT NULL,
	`note` text,
	`created_by` text NOT NULL,
	`archived_at` text,
	`version` integer DEFAULT 1 NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`project_key`) REFERENCES `projects`(`key`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "shared_parts_kind" CHECK("kind" IN ('table', 'model', 'endpoint', 'file', 'other', 'agent_file', 'workflow', 'tool', 'budget', 'doc')),
	CONSTRAINT "shared_parts_key" CHECK(length("key") BETWEEN 3 AND 200 AND substr("key", 1, length("kind") + 1) = "kind" || ':' AND length("key") > length("kind") + 1),
	CONSTRAINT "shared_parts_paths" CHECK(json_valid("paths") AND json_type("paths") = 'array' AND json_array_length("paths") <= 20),
	CONSTRAINT "shared_parts_note" CHECK(length("note") <= 1000)
);--> statement-breakpoint
INSERT INTO `__new_shared_parts` (`id`,`project_key`,`key`,`kind`,`paths`,`single_writer`,`note`,`created_by`,`archived_at`,`version`,`created_at`,`updated_at`)
SELECT `id`,`project_key`,`key`,`kind`,`paths`,`single_writer`,`note`,`created_by`,`archived_at`,`version`,`created_at`,`updated_at` FROM `shared_parts`;--> statement-breakpoint
DROP TABLE `shared_parts`;--> statement-breakpoint
ALTER TABLE `__new_shared_parts` RENAME TO `shared_parts`;--> statement-breakpoint
CREATE UNIQUE INDEX `shared_parts_project_key` ON `shared_parts` (`project_key`,`key`);
