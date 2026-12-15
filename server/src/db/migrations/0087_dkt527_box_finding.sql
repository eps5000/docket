-- DKT-527: what the sweep found on a box whose record closed (work_not_on_origin,
-- work_unreadable or delete_failed), until a "deleted" report clears it. Rows and indexes stay.
ALTER TABLE `dispatches` ADD `box_finding` text;--> statement-breakpoint
ALTER TABLE `dispatches` ADD `box_finding_at` text;
