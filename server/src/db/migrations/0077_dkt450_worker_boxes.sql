CREATE TABLE `worker_boxes` (
  `id` text PRIMARY KEY NOT NULL,
  `dispatch_id` text NOT NULL REFERENCES `dispatches`(`id`) ON DELETE CASCADE,
  `generation` integer NOT NULL CHECK (`generation` >= 1),
  `provider` text NOT NULL,
  `machine_id` text REFERENCES `worker_machines`(`id`) ON DELETE SET NULL,
  `hourly_price_usd` real CHECK (`hourly_price_usd` IS NULL OR `hourly_price_usd` >= 0),
  `reserved_at` text NOT NULL,
  `started_at` text,
  `ended_at` text,
  `hours` real CHECK (`hours` IS NULL OR `hours` >= 0),
  `version` integer NOT NULL DEFAULT 1,
  `created_at` text NOT NULL,
  `updated_at` text NOT NULL
);--> statement-breakpoint
CREATE UNIQUE INDEX `worker_boxes_dispatch_generation` ON `worker_boxes` (`dispatch_id`,`generation`);--> statement-breakpoint
CREATE UNIQUE INDEX `worker_boxes_one_open` ON `worker_boxes` (`dispatch_id`) WHERE `ended_at` IS NULL;--> statement-breakpoint
CREATE INDEX `worker_boxes_open_provider` ON `worker_boxes` (`provider`,`ended_at`) WHERE `ended_at` IS NULL;--> statement-breakpoint
CREATE INDEX `worker_boxes_ended_at` ON `worker_boxes` (`ended_at`,`provider`) WHERE `ended_at` IS NOT NULL;
