ALTER TABLE `decision_records` ADD `building_ticket_id` text;--> statement-breakpoint
ALTER TABLE `decision_records` ADD `build_kind` text CHECK (`build_kind` IS NULL OR `build_kind` IN ('code', 'agent_file'));--> statement-breakpoint
ALTER TABLE `github_prs` ADD `merged_sha` text;--> statement-breakpoint
ALTER TABLE `github_prs` ADD `base_branch` text;--> statement-breakpoint
ALTER TABLE `github_prs` ADD `default_branch` text;
