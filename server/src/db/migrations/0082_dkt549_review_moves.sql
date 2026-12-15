ALTER TABLE `hr_items` ADD COLUMN `move_proposal` text;--> statement-breakpoint
CREATE TABLE `review_item_transfers` (
  `id` text PRIMARY KEY NOT NULL,
  `source_hr_item_id` text NOT NULL REFERENCES `hr_items`(`id`) ON DELETE CASCADE,
  `source_item_id` text NOT NULL REFERENCES `items`(`id`) ON DELETE CASCADE,
  `source_decision_id` text REFERENCES `review_decisions`(`id`) ON DELETE SET NULL,
  `destination_item_id` text NOT NULL REFERENCES `items`(`id`) ON DELETE CASCADE,
  `destination_hr_item_id` text NOT NULL REFERENCES `hr_items`(`id`) ON DELETE CASCADE,
  `reason` text NOT NULL,
  `moved_by` text NOT NULL,
  `moved_at` text NOT NULL,
  `version` integer NOT NULL DEFAULT 1,
  `created_at` text NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  `updated_at` text NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  CONSTRAINT `review_item_transfers_reason` CHECK(length(trim(`reason`)) BETWEEN 1 AND 500)
);--> statement-breakpoint
CREATE UNIQUE INDEX `review_item_transfers_source` ON `review_item_transfers` (`source_hr_item_id`);--> statement-breakpoint
CREATE INDEX `review_item_transfers_destination` ON `review_item_transfers` (`destination_item_id`);--> statement-breakpoint
CREATE INDEX `review_item_transfers_destination_hr` ON `review_item_transfers` (`destination_hr_item_id`);
