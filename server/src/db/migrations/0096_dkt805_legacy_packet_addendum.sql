CREATE TABLE `packet_check_waivers_new` (
  `id` text PRIMARY KEY NOT NULL,
  `packet_id` text NOT NULL REFERENCES `packets`(`id`) ON DELETE cascade,
  `check_id` text NOT NULL REFERENCES `agent_checks`(`id`) ON DELETE cascade,
  `packet_content_hash` text NOT NULL,
  `proposal_hash` text NOT NULL,
  `check_text` text NOT NULL,
  `check_version` integer NOT NULL,
  `fail_evidence` text NOT NULL,
  `gap_index` integer NOT NULL,
  `gap_text` text NOT NULL,
  `source` text NOT NULL CHECK (`source` IN ('submitted', 'owner_addendum')),
  `created_at` text NOT NULL DEFAULT (CURRENT_TIMESTAMP),
  `updated_at` text NOT NULL DEFAULT (CURRENT_TIMESTAMP),
  CONSTRAINT `packet_check_waivers_evidence` CHECK (length(trim(`fail_evidence`)) > 0)
);--> statement-breakpoint
INSERT INTO `packet_check_waivers_new`
  SELECT * FROM `packet_check_waivers`;--> statement-breakpoint
DROP TABLE `packet_check_waivers`;--> statement-breakpoint
ALTER TABLE `packet_check_waivers_new` RENAME TO `packet_check_waivers`;--> statement-breakpoint
CREATE UNIQUE INDEX `packet_check_waivers_packet_check` ON `packet_check_waivers` (`packet_id`,`check_id`);
