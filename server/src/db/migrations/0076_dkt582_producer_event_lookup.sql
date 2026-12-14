CREATE INDEX events_producer_last_seen ON events
  (project_key, replace(replace(lower(trim(label)), '-', ''), '_', ''), at DESC)
  WHERE actor_kind = 'agent' AND label IS NOT NULL;
