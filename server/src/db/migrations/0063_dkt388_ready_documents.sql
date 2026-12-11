-- A Ready child's execution document is not a new planning shape. Earlier
-- document events have no marker and retain their original currency effect.
DROP TRIGGER workflow_planning_summary;
--> statement-breakpoint
CREATE TRIGGER workflow_planning_summary AFTER INSERT ON events
WHEN NEW.item_id IS NOT NULL AND EXISTS (SELECT 1 FROM items WHERE id = NEW.item_id) AND (
  (NEW.type = 'document.added' AND json_extract(NEW.data, '$.kind') = 'planning'
    AND coalesce(json_extract(NEW.data, '$.readiness_shape_change'), 1) = 1)
  OR NEW.type = 'question.withdrawn'
  OR (NEW.type IN ('question.asked', 'question.answered') AND NOT EXISTS (
    SELECT 1 FROM questions q WHERE q.id = json_extract(NEW.data, '$.question_id')
      AND CASE WHEN json_valid(q.form) THEN json_type(q.form, '$.ready_with_gaps') ELSE NULL END = 'object'))) BEGIN
  INSERT INTO workflow_event_summary (item_id, last_planning_change_seq) VALUES (NEW.item_id, NEW.seq)
  ON CONFLICT(item_id) DO UPDATE SET last_planning_change_seq = max(last_planning_change_seq, excluded.last_planning_change_seq);
END;
--> statement-breakpoint
DROP TRIGGER workflow_shape_summary;
--> statement-breakpoint
CREATE TRIGGER workflow_shape_summary AFTER INSERT ON events
WHEN NEW.item_id IS NOT NULL AND EXISTS (SELECT 1 FROM items WHERE id = NEW.item_id) AND (
  NEW.type IN ('shared.declared', 'checks.updated', 'check.updated', 'human_review.declared', 'human_review.updated', 'human_review.removed')
  OR (NEW.type = 'document.added' AND json_extract(NEW.data, '$.kind') = 'planning'
    AND coalesce(json_extract(NEW.data, '$.readiness_shape_change'), 1) = 1)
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
DROP TRIGGER workflow_question_form_summary;
--> statement-breakpoint
CREATE TRIGGER workflow_question_form_summary AFTER UPDATE OF form ON questions BEGIN
  UPDATE workflow_event_summary SET
    last_planning_change_seq = coalesce((SELECT max(e.seq) FROM events e WHERE e.item_id = NEW.item_id AND (
      (e.type = 'document.added' AND json_extract(e.data, '$.kind') = 'planning'
        AND coalesce(json_extract(e.data, '$.readiness_shape_change'), 1) = 1)
      OR e.type = 'question.withdrawn'
      OR (e.type IN ('question.asked', 'question.answered') AND NOT EXISTS (
        SELECT 1 FROM questions q WHERE q.id = json_extract(e.data, '$.question_id')
          AND CASE WHEN json_valid(q.form) THEN json_type(q.form, '$.ready_with_gaps') ELSE NULL END = 'object')))), 0),
    last_shape_change_seq = coalesce((SELECT max(e.seq) FROM events e WHERE e.item_id = NEW.item_id AND (
      e.type IN ('shared.declared', 'checks.updated', 'check.updated', 'human_review.declared', 'human_review.updated', 'human_review.removed')
      OR (e.type = 'document.added' AND json_extract(e.data, '$.kind') = 'planning'
        AND coalesce(json_extract(e.data, '$.readiness_shape_change'), 1) = 1)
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
