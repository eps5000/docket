CREATE TABLE `workflow_meta` (`key` text PRIMARY KEY NOT NULL, `value` text NOT NULL);--> statement-breakpoint
INSERT INTO `workflow_meta` (`key`, `value`) SELECT 'golive_seq', CAST(coalesce(max(`seq`), 0) AS text) FROM `events`;--> statement-breakpoint
CREATE TABLE `workflow_grandfathered` (`epic_id` text PRIMARY KEY NOT NULL REFERENCES `items`(`id`) ON DELETE CASCADE);--> statement-breakpoint
INSERT INTO `workflow_grandfathered` (`epic_id`) SELECT `id` FROM `items` WHERE `type` = 'Epic' AND `status` IN ('ready', 'progress', 'review', 'done');
--> statement-breakpoint
CREATE TABLE `workflow_shadow_mismatches` (`item_id` text PRIMARY KEY NOT NULL REFERENCES `items`(`id`) ON DELETE CASCADE, `project_key` text NOT NULL, `field` text NOT NULL, `legacy` text NOT NULL, `engine` text NOT NULL, `observed_at` text NOT NULL);--> statement-breakpoint
CREATE INDEX `workflow_shadow_project` ON `workflow_shadow_mismatches` (`project_key`, `item_id`);
--> statement-breakpoint
CREATE TABLE workflow_event_summary (
  item_id text PRIMARY KEY NOT NULL,
  first_progress_at text,
  last_join_at text,
  last_join_epic_id text,
  last_planning_change_seq integer NOT NULL DEFAULT 0,
  last_shape_change_seq integer NOT NULL DEFAULT 0
);
--> statement-breakpoint
INSERT INTO workflow_event_summary (item_id)
SELECT DISTINCT item_id FROM events WHERE item_id IS NOT NULL;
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
CREATE TRIGGER workflow_event_summary_insert AFTER INSERT ON events WHEN NEW.item_id IS NOT NULL BEGIN
  INSERT OR IGNORE INTO workflow_event_summary (item_id) VALUES (NEW.item_id);
  UPDATE workflow_event_summary SET
    first_progress_at = CASE WHEN NEW.type = 'item.status_changed' AND json_extract(NEW.data, '$.status.new') = 'progress'
      THEN min(coalesce(first_progress_at, NEW.at), NEW.at) ELSE first_progress_at END,
    last_join_at = CASE WHEN NEW.type = 'item.created' OR (NEW.type = 'item.updated' AND json_extract(NEW.data, '$.changed.epic_id') IS NOT NULL)
      THEN NEW.at ELSE last_join_at END,
    last_join_epic_id = CASE WHEN NEW.type = 'item.created' OR (NEW.type = 'item.updated' AND json_extract(NEW.data, '$.changed.epic_id') IS NOT NULL)
      THEN (SELECT epic_id FROM items WHERE id = NEW.item_id) ELSE last_join_epic_id END,
    last_planning_change_seq = CASE WHEN
      (NEW.type = 'document.added' AND json_extract(NEW.data, '$.kind') = 'planning')
      OR NEW.type = 'question.withdrawn'
      OR (NEW.type IN ('question.asked', 'question.answered') AND NOT EXISTS (
        SELECT 1 FROM questions q WHERE q.id = json_extract(NEW.data, '$.question_id')
          AND CASE WHEN json_valid(q.form) THEN json_type(q.form, '$.ready_with_gaps') ELSE NULL END = 'object'))
      THEN NEW.seq ELSE last_planning_change_seq END,
    last_shape_change_seq = CASE WHEN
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
      OR (NEW.type = 'item.split' AND json_array_length(json_extract(NEW.data, '$.moved')) > 0)
      THEN NEW.seq ELSE last_shape_change_seq END
  WHERE item_id = NEW.item_id;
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
