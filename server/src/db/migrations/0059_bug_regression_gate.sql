ALTER TABLE `items` ADD `regression_gate` integer NOT NULL DEFAULT 0;
--> statement-breakpoint
UPDATE `items` SET `regression_gate` = 1 WHERE `type` = 'Bug' AND `status` IN ('inbox', 'planning');
