-- DKT-60 slices 2-4 contract, data half (DKT-81; BUILD_SPEC §4). The one migration
-- for slices 2-4. It adds:
-- - `projects.workflow_mode`, `kit_approved_at`, `constitution_path`: recorded when the
--   owner approves the onboarding kit (FR-207).
-- - `project_workflows.default_version`: the Docket default a notes version was based
--   on (FR-205, FR-209), backfilled below from each version's title line.
-- - `agent_files.key` also allows the four `template:` keys (FR-201). agent_file_proposals,
--   drift and installs keep their narrower checks: templates are never proposed,
--   drift-checked or installed.
-- - `readiness_results`: one readiness result per ticket checked (FR-305).
-- - `items.midflight_reason`, `midflight_note`: why a ticket joined a started epic (FR-401).
-- - `epic_postmortems`, `epic_lessons`: an epic's postmortem and up to 5 lessons (FR-403).
-- - `decision_records.provenance`, `relayed_from`: relayed owner instructions (FR-406).
--
-- Only `agent_files` is rebuilt (SQLite can't alter a CHECK), with every row copied
-- unchanged, so its versions stay attached by ID; as for 0007, `migrateDb` turns foreign
-- keys off around the run and checks `PRAGMA foreign_key_check` afterwards. `items`,
-- `projects`, `project_workflows` and `decision_records` are altered, not rebuilt (as in
-- 0037): their new CHECKs are column constraints, which ADD COLUMN allows because every
-- existing row is NULL there, so `items` keeps its search and producer-hold triggers. The
-- schema declares the same checks as table checks with the same names and conditions.
--
-- The backfill (FR-205), the rule `notesDefaultVersion` in `@docket/shared` applies at run
-- time: a notes version whose title line (its first non-blank line, without leading `#`s
-- and spaces) is exactly "Workflow (Docket default X)", where X starts with a digit and is
-- up to 20 letters, digits, dots or hyphens, was based on "Docket default X". Every other
-- version, and every empty one, stays NULL.
CREATE TABLE `epic_postmortems` (
	`epic_id` text PRIMARY KEY NOT NULL,
	`project_key` text NOT NULL,
	`midflight_summary` text NOT NULL,
	`coverage_gap_count` integer DEFAULT 0 NOT NULL,
	`signals` text NOT NULL,
	`planning_miss_answers` text NOT NULL,
	`set_by` text NOT NULL,
	`version` integer DEFAULT 1 NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`epic_id`) REFERENCES `items`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`project_key`) REFERENCES `projects`(`key`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "epic_postmortems_coverage_gap_count" CHECK("coverage_gap_count" >= 0)
);--> statement-breakpoint
CREATE INDEX `epic_postmortems_project` ON `epic_postmortems` (`project_key`,`updated_at`);--> statement-breakpoint
CREATE TABLE `epic_lessons` (
	`id` text PRIMARY KEY NOT NULL,
	`epic_id` text NOT NULL,
	`project_key` text NOT NULL,
	`position` integer NOT NULL,
	`text` text NOT NULL,
	`cause_step` text NOT NULL,
	`tags` text NOT NULL,
	`evidence` text NOT NULL,
	`route` text NOT NULL,
	`proposal_id` text,
	`version` integer DEFAULT 1 NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`epic_id`) REFERENCES `epic_postmortems`(`epic_id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`project_key`) REFERENCES `projects`(`key`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "epic_lessons_position" CHECK("position" BETWEEN 1 AND 5),
	CONSTRAINT "epic_lessons_text" CHECK(length("text") BETWEEN 1 AND 400),
	CONSTRAINT "epic_lessons_cause_step" CHECK("cause_step" IN ('spec', 'clarify', 'plan', 'breakdown', 'readiness_check', 'implementation', 'review', 'release', 'coordination', 'other')),
	CONSTRAINT "epic_lessons_route" CHECK("route" IN ('note', 'project')),
	CONSTRAINT "epic_lessons_proposal" CHECK(("route" = 'project') = ("proposal_id" IS NOT NULL))
);--> statement-breakpoint
CREATE UNIQUE INDEX `epic_lessons_epic_position` ON `epic_lessons` (`epic_id`,`position`);--> statement-breakpoint
CREATE INDEX `epic_lessons_project` ON `epic_lessons` (`project_key`,`created_at`);--> statement-breakpoint
CREATE TABLE `readiness_results` (
	`id` text PRIMARY KEY NOT NULL,
	`item_id` text NOT NULL,
	`result` text NOT NULL,
	`label` text NOT NULL,
	`client` text NOT NULL,
	`run_id` text,
	`item_version` integer NOT NULL,
	`note_item_id` text NOT NULL,
	`note_event_seq` integer,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`item_id`) REFERENCES `items`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`run_id`) REFERENCES `runs`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`note_item_id`) REFERENCES `items`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "readiness_results_result" CHECK("result" IN ('pass', 'gaps')),
	CONSTRAINT "readiness_results_label" CHECK(length("label") BETWEEN 1 AND 40),
	CONSTRAINT "readiness_results_item_version" CHECK("item_version" >= 1)
);--> statement-breakpoint
CREATE INDEX `readiness_results_item` ON `readiness_results` (`item_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `readiness_results_note_item` ON `readiness_results` (`note_item_id`);--> statement-breakpoint
CREATE TABLE `__new_agent_files` (
	`id` text PRIMARY KEY NOT NULL,
	`key` text NOT NULL,
	`layer` text NOT NULL,
	`project_key` text,
	`current_version_id` text,
	`bundled_hash_at_edit` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`project_key`) REFERENCES `projects`(`key`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`current_version_id`) REFERENCES `agent_file_versions`(`id`) ON UPDATE no action ON DELETE set null,
	CONSTRAINT "agent_files_layer" CHECK("layer" IN ('bundled', 'service', 'project')),
	CONSTRAINT "agent_files_project_layer" CHECK(("layer" = 'project') = ("project_key" IS NOT NULL)),
	CONSTRAINT "agent_files_key" CHECK("key" = 'agents_block' OR "key" = 'guide:onboarding' OR "key" IN ('template:workflow', 'template:constitution', 'template:agents-paragraph', 'template:reconciliation') OR ("key" GLOB 'skill:?*' AND length("key") <= 66 AND substr("key", 7) NOT GLOB '*[^a-z0-9-]*'))
);--> statement-breakpoint
INSERT INTO `__new_agent_files`("id", "key", "layer", "project_key", "current_version_id", "bundled_hash_at_edit", "created_at", "updated_at") SELECT "id", "key", "layer", "project_key", "current_version_id", "bundled_hash_at_edit", "created_at", "updated_at" FROM `agent_files`;--> statement-breakpoint
DROP TABLE `agent_files`;--> statement-breakpoint
ALTER TABLE `__new_agent_files` RENAME TO `agent_files`;--> statement-breakpoint
CREATE UNIQUE INDEX `agent_files_key_layer` ON `agent_files` (`key`,`layer`) WHERE "project_key" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `agent_files_key_project` ON `agent_files` (`key`,`project_key`) WHERE "project_key" IS NOT NULL;--> statement-breakpoint
CREATE INDEX `agent_files_project` ON `agent_files` (`project_key`);--> statement-breakpoint
ALTER TABLE `projects` ADD `workflow_mode` text CONSTRAINT "projects_workflow_mode" CHECK("workflow_mode" IS NULL OR "workflow_mode" IN ('fresh', 'existing'));--> statement-breakpoint
ALTER TABLE `projects` ADD `kit_approved_at` text;--> statement-breakpoint
ALTER TABLE `projects` ADD `constitution_path` text CONSTRAINT "projects_constitution_path" CHECK("constitution_path" IS NULL OR length("constitution_path") BETWEEN 1 AND 1000);--> statement-breakpoint
ALTER TABLE `project_workflows` ADD `default_version` text CONSTRAINT "project_workflows_default_version" CHECK("default_version" IS NULL OR ("default_version" GLOB 'Docket default [0-9]*' AND length("default_version") <= 35));--> statement-breakpoint
ALTER TABLE `items` ADD `midflight_reason` text CONSTRAINT "items_midflight_reason" CHECK("midflight_reason" IS NULL OR "midflight_reason" IN ('known_gap', 'new_scope', 'external', 'planning_miss', 'defect'));--> statement-breakpoint
ALTER TABLE `items` ADD `midflight_note` text CONSTRAINT "items_midflight_note" CHECK(("midflight_note" IS NULL) = ("midflight_reason" IS NULL) AND ("midflight_note" IS NULL OR length("midflight_note") BETWEEN 1 AND 500));--> statement-breakpoint
ALTER TABLE `decision_records` ADD `provenance` text CONSTRAINT "decision_records_provenance" CHECK("provenance" IS NULL OR "provenance" IN ('agent', 'relayed'));--> statement-breakpoint
ALTER TABLE `decision_records` ADD `relayed_from` text CONSTRAINT "decision_records_relayed_from" CHECK(("relayed_from" IS NOT NULL) = ("provenance" IS 'relayed') AND ("relayed_from" IS NULL OR length("relayed_from") BETWEEN 1 AND 200));--> statement-breakpoint
WITH body AS (
	SELECT "id", ltrim("content_md", ' ' || char(9, 10, 13)) AS c FROM `project_workflows`
), title AS (
	SELECT "id", ltrim(rtrim(CASE WHEN instr(c, char(10)) > 0 THEN substr(c, 1, instr(c, char(10)) - 1) ELSE c END, ' ' || char(9, 13)), '# ' || char(9)) AS t FROM body
), based AS (
	SELECT "id", substr(t, 26, length(t) - 26) AS x FROM title WHERE t GLOB 'Workflow (Docket default *)'
)
UPDATE `project_workflows` SET "default_version" = 'Docket default ' || (SELECT x FROM based WHERE based."id" = `project_workflows`."id")
WHERE "id" IN (SELECT "id" FROM based WHERE length(x) BETWEEN 1 AND 20 AND x GLOB '[0-9]*' AND x NOT GLOB '*[^0-9A-Za-z.-]*');
