ALTER TABLE `hr_items` ADD COLUMN `must_pass_before_release` integer NOT NULL DEFAULT 0 CHECK (`must_pass_before_release` IN (0, 1));--> statement-breakpoint
ALTER TABLE `hr_items` ADD COLUMN `must_pass_reason` text CHECK ((`must_pass_before_release` = 0 AND `must_pass_reason` IS NULL) OR (`must_pass_before_release` = 1 AND length(trim(`must_pass_reason`)) BETWEEN 1 AND 500));
