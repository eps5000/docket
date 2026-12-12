ALTER TABLE `dispatches` ADD COLUMN `runner_id` text;--> statement-breakpoint
ALTER TABLE `dispatches` ADD COLUMN `claim_request_hash` text;--> statement-breakpoint
ALTER TABLE `dispatches` ADD COLUMN `lease_token_hash` text;--> statement-breakpoint
ALTER TABLE `dispatches` ADD COLUMN `lease_until` text;--> statement-breakpoint
ALTER TABLE `dispatches` ADD COLUMN `output_sequence` integer NOT NULL DEFAULT 0;--> statement-breakpoint
ALTER TABLE `dispatches` ADD COLUMN `output_hash` text;--> statement-breakpoint
ALTER TABLE `dispatches` ADD COLUMN `process_state` text;--> statement-breakpoint
ALTER TABLE `dispatches` ADD COLUMN `turn_state` text;--> statement-breakpoint
ALTER TABLE `dispatches` ADD COLUMN `state_observed_at` text;--> statement-breakpoint
ALTER TABLE `dispatches` ADD COLUMN `box_state` text;--> statement-breakpoint
ALTER TABLE `dispatches` ADD COLUMN `box_observed_at` text;--> statement-breakpoint
ALTER TABLE `dispatches` ADD COLUMN `end_outcome` text;--> statement-breakpoint
ALTER TABLE `worker_sessions` ADD COLUMN `mcp_session_id` text;
