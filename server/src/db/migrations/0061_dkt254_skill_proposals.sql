-- DKT-254: retain the explicit override reason and allow a recorded withdrawal.
-- Rebuild to widen the proposal state CHECK; migrateDb disables foreign keys
-- around migrations and checks them before restoring enforcement.
CREATE TABLE `__new_agent_file_proposals` (
  `id` text PRIMARY KEY NOT NULL,
  `project_key` text,
  `file_key` text NOT NULL,
  `content` text NOT NULL,
  `reason` text NOT NULL,
  `project_override` text,
  `based_on_version_id` text,
  `run_id` text,
  `proposed_by` text NOT NULL,
  `proposed_session_id` text,
  `state` text DEFAULT 'pending' NOT NULL,
  `decided_at` text,
  `decided_note` text,
  `result_version_id` text,
  `created_at` text NOT NULL,
  `updated_at` text NOT NULL,
  FOREIGN KEY (`project_key`) REFERENCES `projects`(`key`) ON UPDATE no action ON DELETE cascade,
  FOREIGN KEY (`run_id`) REFERENCES `runs`(`id`) ON UPDATE no action ON DELETE set null,
  CONSTRAINT "agent_file_proposals_state" CHECK("state" IN ('pending', 'approved', 'declined', 'withdrawn')),
  CONSTRAINT "agent_file_proposals_file_key" CHECK("file_key" = 'workflow' OR ("file_key" = 'agents_block' OR ("file_key" GLOB 'skill:?*' AND length("file_key") <= 66 AND substr("file_key", 7) NOT GLOB '*[^a-z0-9-]*'))),
  CONSTRAINT "agent_file_proposals_workflow_project" CHECK("file_key" <> 'workflow' OR "project_key" IS NOT NULL),
  CONSTRAINT "agent_file_proposals_content" CHECK(CASE WHEN "file_key" = 'workflow' THEN length("content") <= 10000 ELSE length("content") BETWEEN 1 AND 50000 END),
  CONSTRAINT "agent_file_proposals_reason" CHECK(length("reason") BETWEEN 1 AND 500),
  CONSTRAINT "agent_file_proposals_override" CHECK("project_override" IS NULL OR length("project_override") BETWEEN 1 AND 500),
  CONSTRAINT "agent_file_proposals_decided_note" CHECK("decided_note" IS NULL OR length("decided_note") <= 500),
  CONSTRAINT "agent_file_proposals_decided" CHECK(("state" = 'pending') = ("decided_at" IS NULL))
);
--> statement-breakpoint
INSERT INTO `__new_agent_file_proposals` (`id`, `project_key`, `file_key`, `content`, `reason`, `based_on_version_id`, `run_id`, `proposed_by`, `state`, `decided_at`, `decided_note`, `result_version_id`, `created_at`, `updated_at`)
SELECT `id`, `project_key`, `file_key`, `content`, `reason`, `based_on_version_id`, `run_id`, `proposed_by`, `state`, `decided_at`, `decided_note`, `result_version_id`, `created_at`, `updated_at` FROM `agent_file_proposals`;
--> statement-breakpoint
DROP TABLE `agent_file_proposals`;
--> statement-breakpoint
ALTER TABLE `__new_agent_file_proposals` RENAME TO `agent_file_proposals`;
--> statement-breakpoint
CREATE INDEX `agent_file_proposals_target` ON `agent_file_proposals` (`project_key`,`file_key`,`state`);
--> statement-breakpoint
CREATE INDEX `agent_file_proposals_run` ON `agent_file_proposals` (`run_id`);
