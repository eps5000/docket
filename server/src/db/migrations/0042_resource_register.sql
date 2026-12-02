CREATE TABLE `resource_register` (
	`id` text PRIMARY KEY NOT NULL,
	`request_key` text NOT NULL,
	`request_hash` text NOT NULL,
	`kind` text NOT NULL,
	`state` text NOT NULL,
	`custody` text NOT NULL,
	`item_id` text NOT NULL,
	`run_id` text NOT NULL,
	`pending_transfer_key` text,
	`dispatch_id` text,
	`host_id` text NOT NULL,
	`identity_key` text,
	`identity` text,
	`receipt_boundary` text NOT NULL,
	`lease_holder` text NOT NULL,
	`lease_expires_at` text NOT NULL,
	`observed_at` text,
	`observation_source` text,
	`measure_bytes` integer,
	`measure_at` text,
	`hold_reason` text,
	`released_at` text,
	`version` integer DEFAULT 1 NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`item_id`) REFERENCES `items`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`run_id`) REFERENCES `runs`(`id`) ON UPDATE no action ON DELETE restrict,
	CONSTRAINT "resource_register_kind" CHECK("kind" IN ('worktree', 'worker', 'process', 'port', 'container', 'temp_dir', 'dev_server', 'session', 'other')),
	CONSTRAINT "resource_register_state" CHECK("state" IN ('pending', 'active', 'unknown', 'failed', 'released')),
	CONSTRAINT "resource_register_custody" CHECK("custody" IN ('exact', 'declared', 'held')),
	CONSTRAINT "resource_register_request_len" CHECK(length("request_key") BETWEEN 8 AND 100),
	CONSTRAINT "resource_register_host_len" CHECK(length("host_id") BETWEEN 1 AND 80)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `resource_register_request` ON `resource_register` (`request_key`);--> statement-breakpoint
CREATE UNIQUE INDEX `resource_register_identity` ON `resource_register` (`identity_key`);--> statement-breakpoint
CREATE INDEX `resource_register_item` ON `resource_register` (`item_id`);--> statement-breakpoint
CREATE INDEX `resource_register_run` ON `resource_register` (`run_id`);--> statement-breakpoint
CREATE TABLE `resource_transfer_requests` (
	`id` text PRIMARY KEY NOT NULL,
	`resource_id` text NOT NULL,
	`request_key` text NOT NULL,
	`request_hash` text NOT NULL,
	`from_run_id` text NOT NULL,
	`target_run_id` text NOT NULL,
	`lease_seconds` integer NOT NULL,
	`state` text NOT NULL,
	`version` integer DEFAULT 1 NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`resource_id`) REFERENCES `resource_register`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`from_run_id`) REFERENCES `runs`(`id`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`target_run_id`) REFERENCES `runs`(`id`) ON UPDATE no action ON DELETE restrict,
	CONSTRAINT "resource_transfer_state" CHECK("state" IN ('pending', 'unknown', 'failed', 'completed'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `resource_transfer_request_key` ON `resource_transfer_requests` (`request_key`);--> statement-breakpoint
CREATE INDEX `resource_transfer_resource` ON `resource_transfer_requests` (`resource_id`);
--> statement-breakpoint
CREATE TABLE `resource_renewal_requests` (
	`id` text PRIMARY KEY NOT NULL,
	`resource_id` text NOT NULL,
	`request_key` text NOT NULL,
	`request_hash` text NOT NULL,
	`lease_expires_at` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`resource_id`) REFERENCES `resource_register`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `resource_renewal_request_key` ON `resource_renewal_requests` (`request_key`);--> statement-breakpoint
CREATE INDEX `resource_renewal_resource` ON `resource_renewal_requests` (`resource_id`);