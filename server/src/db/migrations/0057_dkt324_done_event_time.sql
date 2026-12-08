CREATE INDEX IF NOT EXISTS `events_done_at` ON `events` (`at`, `seq`)
  WHERE `type` = 'item.status_changed' AND json_extract(`data`, '$.status.new') = 'done';
