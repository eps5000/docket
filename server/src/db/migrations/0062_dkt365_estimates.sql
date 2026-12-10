-- DKT-365 (DKT-359): per-phase estimates on items, PR changed lines and PR
-- merge-queue entries and exits. The one DKT-359 migration; DKT-366 writes
-- the github_prs and queue-event facts.
ALTER TABLE `items` ADD `estimate` text;
--> statement-breakpoint
ALTER TABLE `items` ADD `estimate_set_by` text;
--> statement-breakpoint
ALTER TABLE `items` ADD `estimate_set_at` text;
--> statement-breakpoint
ALTER TABLE `items` ADD `estimate_baseline` text;
--> statement-breakpoint
ALTER TABLE `items` ADD `estimate_gate` integer NOT NULL DEFAULT 0;
--> statement-breakpoint
UPDATE `items` SET `estimate_gate` = 1 WHERE `type` IN ('Implementation', 'Bug') AND `status` IN ('inbox', 'planning');
--> statement-breakpoint
ALTER TABLE `github_prs` ADD `additions` integer;
--> statement-breakpoint
ALTER TABLE `github_prs` ADD `deletions` integer;
--> statement-breakpoint
CREATE TABLE `github_pr_queue_events` (
  `id` text PRIMARY KEY NOT NULL,
  `pr_id` text NOT NULL,
  `kind` text NOT NULL,
  `at` text NOT NULL,
  `source` text NOT NULL,
  `created_at` text NOT NULL,
  `updated_at` text NOT NULL,
  FOREIGN KEY (`pr_id`) REFERENCES `github_prs`(`id`) ON UPDATE no action ON DELETE cascade,
  CONSTRAINT "github_pr_queue_events_kind" CHECK("kind" IN ('entered', 'left')),
  CONSTRAINT "github_pr_queue_events_source" CHECK("source" IN ('mergify_label', 'github_queue'))
);
--> statement-breakpoint
CREATE INDEX `github_pr_queue_events_pr` ON `github_pr_queue_events` (`pr_id`,`at`);
