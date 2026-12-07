CREATE INDEX `items_roadmap_candidates` ON `items` (`type`,`status`,`archived_at`,`project_key`);--> statement-breakpoint
CREATE TABLE `roadmap_entries` (
  `epic_id` text PRIMARY KEY NOT NULL REFERENCES `items`(`id`) ON DELETE CASCADE,
  `rank` integer NOT NULL CHECK (`rank` > 0),
  `promoted_inbox` integer NOT NULL DEFAULT 0 CHECK (`promoted_inbox` IN (0, 1)),
  `committed_at` text NOT NULL,
  `updated_at` text NOT NULL
);--> statement-breakpoint
CREATE UNIQUE INDEX `roadmap_entries_rank` ON `roadmap_entries` (`rank`);--> statement-breakpoint
CREATE TABLE `roadmap_revision` (
  `id` integer PRIMARY KEY NOT NULL CHECK (`id` = 1),
  `revision` integer NOT NULL CHECK (`revision` >= 1)
);--> statement-breakpoint
INSERT INTO `roadmap_revision` (`id`,`revision`) VALUES (1,1);--> statement-breakpoint
INSERT INTO `roadmap_entries` (`epic_id`,`rank`,`promoted_inbox`,`committed_at`,`updated_at`)
SELECT `id`, row_number() OVER (ORDER BY `created_at`, `id`), 0,
  strftime('%Y-%m-%dT%H:%M:%fZ','now'), strftime('%Y-%m-%dT%H:%M:%fZ','now')
FROM `items`
WHERE `type` = 'Epic' AND `status` IN ('planning','ready','progress','review')
  AND `archived_at` IS NULL
ORDER BY `created_at`, `id`;
