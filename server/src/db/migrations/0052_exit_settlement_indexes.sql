CREATE INDEX `events_settle_accept` ON `events` (`item_id`,`seq`) WHERE type = 'item.updated' AND json_extract(data, '$.changed.acceptance') IS NOT NULL;--> statement-breakpoint
CREATE INDEX `events_settle_link_from` ON `events` (json_extract(data, '$.from'),`seq`) WHERE type = 'link.added';--> statement-breakpoint
CREATE INDEX `events_settle_review` ON `events` (`item_id`,json_extract(data, '$.settles_partial_exit'),`seq`) WHERE type = 'review.decided';--> statement-breakpoint
CREATE INDEX `events_settle_closed` ON `events` (`item_id`,`seq`) WHERE type = 'item.status_changed' AND json_extract(data, '$.status.new') IN ('done', 'canceled');
