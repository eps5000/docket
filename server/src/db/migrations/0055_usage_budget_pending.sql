CREATE INDEX `runs_item_state` ON `runs` (`item_id`,`state`);--> statement-breakpoint
CREATE TABLE `usage_budget_pending` (
  `run_id` text PRIMARY KEY NOT NULL REFERENCES `runs`(`id`) ON DELETE CASCADE,
  `state` text NOT NULL DEFAULT 'pending' CHECK (`state` IN ('pending', 'released')),
  `reason` text
);--> statement-breakpoint
CREATE INDEX `usage_budget_pending_state` ON `usage_budget_pending` (`state`,`run_id`);--> statement-breakpoint
INSERT INTO `usage_budget_pending` (`run_id`)
SELECT `id` FROM `runs`
WHERE `state` IN ('open', 'needs_input', 'parked')
  AND json_type(`external`, '$.docket_task') IS NOT NULL;
