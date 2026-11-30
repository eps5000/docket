-- DKT-60 slice 1 contract (DKT-63; BUILD_SPEC §4, §5.42-§5.45). Add only: no row changes.
-- - `hr_items.kind`: `release_accept` for a Release's accept item (FR-108), one per Release.
-- - `items.ready_acceptance`: the acceptance lines at the latest move to Ready (FR-109).
-- - `items.producer`, `producer_at`, `producer_session`: an epic's recorded producer (FR-112).
-- - `review_moves`: agents' pending moves of review items to agent checks (FR-107).
-- - `packets.built_from_documents`: a commitless packet's document versions (FR-115).
--
-- Unlike drizzle-kit's output, `items` and `hr_items` are not rebuilt: the two new
-- CHECK constraints are added as column constraints, which SQLite allows in ADD COLUMN
-- (every existing row is NULL there). The schema declares them as table checks with the
-- same names and conditions; rebuilding `items` would drop and recreate its search and
-- producer-hold triggers for no gain.
CREATE TABLE `review_moves` (
	`id` text PRIMARY KEY NOT NULL,
	`item_id` text NOT NULL,
	`hr_item_id` text,
	`step_text` text NOT NULL,
	`check_text` text NOT NULL,
	`reason` text NOT NULL,
	`state` text DEFAULT 'pending' NOT NULL,
	`requested_by` text NOT NULL,
	`decided_at` text,
	`check_id` text,
	`version` integer DEFAULT 1 NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`item_id`) REFERENCES `items`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`hr_item_id`) REFERENCES `hr_items`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`check_id`) REFERENCES `agent_checks`(`id`) ON UPDATE no action ON DELETE set null,
	CONSTRAINT "review_moves_state" CHECK("state" IN ('pending', 'approved', 'kept')),
	CONSTRAINT "review_moves_step_text" CHECK(length("step_text") BETWEEN 1 AND 500),
	CONSTRAINT "review_moves_check_text" CHECK(length("check_text") BETWEEN 1 AND 500),
	CONSTRAINT "review_moves_reason" CHECK(length("reason") BETWEEN 1 AND 500)
);
--> statement-breakpoint
CREATE INDEX `review_moves_item` ON `review_moves` (`item_id`);--> statement-breakpoint
CREATE INDEX `review_moves_state` ON `review_moves` (`state`);--> statement-breakpoint
CREATE UNIQUE INDEX `review_moves_one_pending` ON `review_moves` (`hr_item_id`) WHERE "state" = 'pending';--> statement-breakpoint
ALTER TABLE `hr_items` ADD `kind` text CONSTRAINT "hr_items_kind" CHECK("kind" IS NULL OR "kind" IN ('release_accept'));--> statement-breakpoint
CREATE UNIQUE INDEX `hr_items_one_release_accept` ON `hr_items` (`item_id`) WHERE "kind" = 'release_accept';--> statement-breakpoint
ALTER TABLE `items` ADD `ready_acceptance` text;--> statement-breakpoint
ALTER TABLE `items` ADD `producer` text CONSTRAINT "items_producer" CHECK("producer" IS NULL OR length("producer") BETWEEN 1 AND 40);--> statement-breakpoint
ALTER TABLE `items` ADD `producer_at` text;--> statement-breakpoint
ALTER TABLE `items` ADD `producer_session` text;--> statement-breakpoint
ALTER TABLE `packets` ADD `built_from_documents` text;
