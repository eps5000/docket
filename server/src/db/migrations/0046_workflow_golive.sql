CREATE TABLE `workflow_meta` (`key` text PRIMARY KEY NOT NULL, `value` text NOT NULL);--> statement-breakpoint
INSERT INTO `workflow_meta` (`key`, `value`) SELECT 'golive_seq', CAST(coalesce(max(`seq`), 0) AS text) FROM `events`;--> statement-breakpoint
CREATE TABLE `workflow_grandfathered` (`epic_id` text PRIMARY KEY NOT NULL REFERENCES `items`(`id`) ON DELETE CASCADE);--> statement-breakpoint
INSERT INTO `workflow_grandfathered` (`epic_id`) SELECT `id` FROM `items` WHERE `type` = 'Epic' AND `status` IN ('ready', 'progress', 'review', 'done');
--> statement-breakpoint
CREATE TABLE `workflow_shadow_mismatches` (`item_id` text PRIMARY KEY NOT NULL REFERENCES `items`(`id`) ON DELETE CASCADE, `project_key` text NOT NULL, `field` text NOT NULL, `legacy` text NOT NULL, `engine` text NOT NULL, `observed_at` text NOT NULL);--> statement-breakpoint
CREATE INDEX `workflow_shadow_project` ON `workflow_shadow_mismatches` (`project_key`, `item_id`);
--> statement-breakpoint
CREATE TABLE workflow_event_summary (
  item_id text PRIMARY KEY NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  first_progress_at text,
  last_join_at text,
  last_join_epic_id text,
  last_planning_change_seq integer NOT NULL DEFAULT 0,
  last_shape_change_seq integer NOT NULL DEFAULT 0
);
--> statement-breakpoint
INSERT INTO workflow_event_summary (item_id)
SELECT DISTINCT e.item_id FROM events e JOIN items i ON i.id = e.item_id;
--> statement-breakpoint
UPDATE workflow_event_summary AS s SET
  first_progress_at = (SELECT min(e.at) FROM events e WHERE e.item_id = s.item_id
    AND e.type = 'item.status_changed' AND json_extract(e.data, '$.status.new') = 'progress'),
  last_join_epic_id = (SELECT i.epic_id FROM items i WHERE i.id = s.item_id),
  last_join_at = (SELECT max(e.at) FROM events e JOIN items i ON i.id = s.item_id
    WHERE e.item_id = s.item_id AND (e.type = 'item.created'
      OR (e.type = 'item.updated' AND json_extract(e.data, '$.changed.epic_id.new') = i.epic_id))),
  last_planning_change_seq = coalesce((SELECT max(e.seq) FROM events e WHERE e.item_id = s.item_id AND (
    (e.type = 'document.added' AND json_extract(e.data, '$.kind') = 'planning')
    OR e.type = 'question.withdrawn'
    OR (e.type IN ('question.asked', 'question.answered') AND NOT EXISTS (
      SELECT 1 FROM questions q WHERE q.id = json_extract(e.data, '$.question_id')
        AND CASE WHEN json_valid(q.form) THEN json_type(q.form, '$.ready_with_gaps') ELSE NULL END = 'object')))), 0),
  last_shape_change_seq = coalesce((SELECT max(e.seq) FROM events e WHERE e.item_id = s.item_id AND (
    e.type IN ('shared.declared', 'checks.updated', 'check.updated', 'human_review.declared', 'human_review.updated', 'human_review.removed')
    OR (e.type = 'document.added' AND json_extract(e.data, '$.kind') = 'planning')
    OR e.type = 'question.withdrawn'
    OR (e.type IN ('question.asked', 'question.answered') AND NOT EXISTS (
      SELECT 1 FROM questions q WHERE q.id = json_extract(e.data, '$.question_id')
        AND CASE WHEN json_valid(q.form) THEN json_type(q.form, '$.ready_with_gaps') ELSE NULL END = 'object'))
    OR (e.type IN ('link.added', 'link.removed') AND json_extract(e.data, '$.type') = 'blocks')
    OR (e.type = 'link.updated' AND EXISTS (
      SELECT 1 FROM links l WHERE l.id = json_extract(e.data, '$.link_id') AND l.type = 'blocks'))
    OR (e.type = 'item.updated' AND (
      json_extract(e.data, '$.changed.title') IS NOT NULL OR json_extract(e.data, '$.changed.description_md') IS NOT NULL
      OR json_extract(e.data, '$.changed.outcome_md') IS NOT NULL OR json_extract(e.data, '$.changed.acceptance') IS NOT NULL
      OR json_extract(e.data, '$.changed.type') IS NOT NULL OR json_extract(e.data, '$.changed.epic_id') IS NOT NULL
      OR json_extract(e.data, '$.changed.known_gaps') IS NOT NULL OR json_extract(e.data, '$.changed.effort') IS NOT NULL
      OR json_extract(e.data, '$.changed.rollout') IS NOT NULL))
    OR (e.type = 'item.split' AND json_array_length(json_extract(e.data, '$.moved')) > 0))), 0);
--> statement-breakpoint
CREATE TRIGGER workflow_progress_summary AFTER INSERT ON events
WHEN NEW.item_id IS NOT NULL AND EXISTS (SELECT 1 FROM items WHERE id = NEW.item_id) AND NEW.type = 'item.status_changed'
  AND json_extract(NEW.data, '$.status.new') = 'progress' BEGIN
  INSERT INTO workflow_event_summary (item_id, first_progress_at) VALUES (NEW.item_id, NEW.at)
  ON CONFLICT(item_id) DO UPDATE SET first_progress_at = min(coalesce(first_progress_at, excluded.first_progress_at), excluded.first_progress_at);
END;
--> statement-breakpoint
CREATE TRIGGER workflow_join_summary AFTER INSERT ON events
WHEN NEW.item_id IS NOT NULL AND EXISTS (SELECT 1 FROM items WHERE id = NEW.item_id) AND (NEW.type = 'item.created'
  OR (NEW.type = 'item.updated' AND json_extract(NEW.data, '$.changed.epic_id') IS NOT NULL)) BEGIN
  INSERT INTO workflow_event_summary (item_id, last_join_at, last_join_epic_id)
  VALUES (NEW.item_id, NEW.at, (SELECT epic_id FROM items WHERE id = NEW.item_id))
  ON CONFLICT(item_id) DO UPDATE SET last_join_at = excluded.last_join_at,
    last_join_epic_id = excluded.last_join_epic_id;
END;
--> statement-breakpoint
-- Undo restores item rows without replaying their original change data. A
-- changed epic association must be reconciled against the current item row.
CREATE TRIGGER workflow_join_on_item_update AFTER UPDATE OF epic_id ON items BEGIN
  INSERT INTO workflow_event_summary (item_id, last_join_at, last_join_epic_id)
  VALUES (NEW.id,
    (SELECT max(e.at) FROM events e WHERE e.item_id = NEW.id AND (
      e.type = 'item.created' OR
      (e.type = 'item.updated' AND json_extract(e.data, '$.changed.epic_id.new') = NEW.epic_id))),
    NEW.epic_id)
  ON CONFLICT(item_id) DO UPDATE SET last_join_at = excluded.last_join_at,
    last_join_epic_id = excluded.last_join_epic_id;
END;
--> statement-breakpoint
CREATE TRIGGER workflow_planning_summary AFTER INSERT ON events
WHEN NEW.item_id IS NOT NULL AND EXISTS (SELECT 1 FROM items WHERE id = NEW.item_id) AND (
  (NEW.type = 'document.added' AND json_extract(NEW.data, '$.kind') = 'planning')
  OR NEW.type = 'question.withdrawn'
  OR (NEW.type IN ('question.asked', 'question.answered') AND NOT EXISTS (
    SELECT 1 FROM questions q WHERE q.id = json_extract(NEW.data, '$.question_id')
      AND CASE WHEN json_valid(q.form) THEN json_type(q.form, '$.ready_with_gaps') ELSE NULL END = 'object'))) BEGIN
  INSERT INTO workflow_event_summary (item_id, last_planning_change_seq) VALUES (NEW.item_id, NEW.seq)
  ON CONFLICT(item_id) DO UPDATE SET last_planning_change_seq = max(last_planning_change_seq, excluded.last_planning_change_seq);
END;
--> statement-breakpoint
CREATE TRIGGER workflow_shape_summary AFTER INSERT ON events
WHEN NEW.item_id IS NOT NULL AND EXISTS (SELECT 1 FROM items WHERE id = NEW.item_id) AND (
  NEW.type IN ('shared.declared', 'checks.updated', 'check.updated', 'human_review.declared', 'human_review.updated', 'human_review.removed')
  OR (NEW.type = 'document.added' AND json_extract(NEW.data, '$.kind') = 'planning')
  OR NEW.type = 'question.withdrawn'
  OR (NEW.type IN ('question.asked', 'question.answered') AND NOT EXISTS (
    SELECT 1 FROM questions q WHERE q.id = json_extract(NEW.data, '$.question_id')
      AND CASE WHEN json_valid(q.form) THEN json_type(q.form, '$.ready_with_gaps') ELSE NULL END = 'object'))
  OR (NEW.type IN ('link.added', 'link.removed') AND json_extract(NEW.data, '$.type') = 'blocks')
  OR (NEW.type = 'link.updated' AND EXISTS (
    SELECT 1 FROM links l WHERE l.id = json_extract(NEW.data, '$.link_id') AND l.type = 'blocks'))
  OR (NEW.type = 'item.updated' AND (
    json_extract(NEW.data, '$.changed.title') IS NOT NULL OR json_extract(NEW.data, '$.changed.description_md') IS NOT NULL
    OR json_extract(NEW.data, '$.changed.outcome_md') IS NOT NULL OR json_extract(NEW.data, '$.changed.acceptance') IS NOT NULL
    OR json_extract(NEW.data, '$.changed.type') IS NOT NULL OR json_extract(NEW.data, '$.changed.epic_id') IS NOT NULL
    OR json_extract(NEW.data, '$.changed.known_gaps') IS NOT NULL OR json_extract(NEW.data, '$.changed.effort') IS NOT NULL
    OR json_extract(NEW.data, '$.changed.rollout') IS NOT NULL))
  OR (NEW.type = 'item.split' AND json_array_length(json_extract(NEW.data, '$.moved')) > 0)) BEGIN
  INSERT INTO workflow_event_summary (item_id, last_shape_change_seq) VALUES (NEW.item_id, NEW.seq)
  ON CONFLICT(item_id) DO UPDATE SET last_shape_change_seq = max(last_shape_change_seq, excluded.last_shape_change_seq);
END;
--> statement-breakpoint
CREATE INDEX events_item_type_seq ON events (item_id, type, seq);
--> statement-breakpoint
CREATE INDEX events_ready_item_seq ON events (item_id, seq)
  WHERE type = 'item.status_changed' AND json_extract(data, '$.status.new') = 'ready';
--> statement-breakpoint
-- A question may acquire its Ready-with-gaps form after being asked. Reclassify
-- that item's cursors on the write, preserving the legacy current-form rule.
CREATE TRIGGER workflow_question_form_summary AFTER UPDATE OF form ON questions BEGIN
  UPDATE workflow_event_summary SET
    last_planning_change_seq = coalesce((SELECT max(e.seq) FROM events e WHERE e.item_id = NEW.item_id AND (
      (e.type = 'document.added' AND json_extract(e.data, '$.kind') = 'planning')
      OR e.type = 'question.withdrawn'
      OR (e.type IN ('question.asked', 'question.answered') AND NOT EXISTS (
        SELECT 1 FROM questions q WHERE q.id = json_extract(e.data, '$.question_id')
          AND CASE WHEN json_valid(q.form) THEN json_type(q.form, '$.ready_with_gaps') ELSE NULL END = 'object')))), 0),
    last_shape_change_seq = coalesce((SELECT max(e.seq) FROM events e WHERE e.item_id = NEW.item_id AND (
      e.type IN ('shared.declared', 'checks.updated', 'check.updated', 'human_review.declared', 'human_review.updated', 'human_review.removed')
      OR (e.type = 'document.added' AND json_extract(e.data, '$.kind') = 'planning')
      OR e.type = 'question.withdrawn'
      OR (e.type IN ('question.asked', 'question.answered') AND NOT EXISTS (
        SELECT 1 FROM questions q WHERE q.id = json_extract(e.data, '$.question_id')
          AND CASE WHEN json_valid(q.form) THEN json_type(q.form, '$.ready_with_gaps') ELSE NULL END = 'object'))
      OR (e.type IN ('link.added', 'link.removed') AND json_extract(e.data, '$.type') = 'blocks')
      OR (e.type = 'link.updated' AND EXISTS (
        SELECT 1 FROM links l WHERE l.id = json_extract(e.data, '$.link_id') AND l.type = 'blocks'))
      OR (e.type = 'item.updated' AND (
        json_extract(e.data, '$.changed.title') IS NOT NULL OR json_extract(e.data, '$.changed.description_md') IS NOT NULL
        OR json_extract(e.data, '$.changed.outcome_md') IS NOT NULL OR json_extract(e.data, '$.changed.acceptance') IS NOT NULL
        OR json_extract(e.data, '$.changed.type') IS NOT NULL OR json_extract(e.data, '$.changed.epic_id') IS NOT NULL
        OR json_extract(e.data, '$.changed.known_gaps') IS NOT NULL OR json_extract(e.data, '$.changed.effort') IS NOT NULL
        OR json_extract(e.data, '$.changed.rollout') IS NOT NULL))
      OR (e.type = 'item.split' AND json_array_length(json_extract(e.data, '$.moved')) > 0))), 0)
  WHERE item_id = NEW.item_id;
END;
