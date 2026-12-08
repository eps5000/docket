CREATE INDEX IF NOT EXISTS `events_done_at` ON `events` (`at`, `seq`)
  WHERE `type` = 'item.status_changed' AND json_extract(`data`, '$.status.new') = 'done';
--> statement-breakpoint
UPDATE `items`
SET `closed_at` = (
    SELECT e.`at` FROM `events` e
    WHERE e.`item_id` = `items`.`id` AND e.`type` = 'item.status_changed'
      AND json_extract(e.`data`, '$.status.new') = 'done'
    ORDER BY e.`seq` DESC LIMIT 1
  ),
  `closed_by` = COALESCE(`closed_by`, (
    SELECT CASE WHEN e.`actor_kind` = 'owner' THEN 'owner' ELSE 'agent' END
    FROM `events` e
    WHERE e.`item_id` = `items`.`id` AND e.`type` = 'item.status_changed'
      AND json_extract(e.`data`, '$.status.new') = 'done'
    ORDER BY e.`seq` DESC LIMIT 1
  ))
WHERE `status` IN ('done') AND `closed_at` IS NULL
  AND EXISTS (
    SELECT 1 FROM `events` e
    WHERE e.`item_id` = `items`.`id` AND e.`type` = 'item.status_changed'
      AND json_extract(e.`data`, '$.status.new') = 'done'
  );
