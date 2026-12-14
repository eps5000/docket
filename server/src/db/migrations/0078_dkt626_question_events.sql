-- Only planning requests affect readiness. These trigger replacements never
-- rewrite stored summaries, so existing markers retain their exact values.
DROP TRIGGER workflow_planning_summary;
--> statement-breakpoint
CREATE TRIGGER workflow_planning_summary AFTER INSERT ON events
WHEN NEW.item_id IS NOT NULL AND EXISTS (SELECT 1 FROM items WHERE id = NEW.item_id) AND (
  (NEW.type = 'document.added' AND json_extract(NEW.data, '$.kind') = 'planning'
    AND coalesce(json_extract(NEW.data, '$.readiness_shape_change'), 1) = 1)
  OR (NEW.type IN ('question.asked', 'question.answered', 'question.withdrawn') AND EXISTS (
    SELECT 1 FROM questions q WHERE q.id = json_extract(NEW.data, '$.question_id')
      AND CASE WHEN json_valid(q.form) THEN (
        json_extract(q.form, '$.form.kind') IN ('confirm_outcomes', 'approve_planning_set')
        OR (NEW.type = 'question.withdrawn' AND json_type(q.form, '$.ready_with_gaps') = 'object')
      ) ELSE 0 END))
) BEGIN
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
  OR (NEW.type IN ('question.asked', 'question.answered', 'question.withdrawn') AND EXISTS (
    SELECT 1 FROM questions q WHERE q.id = json_extract(NEW.data, '$.question_id')
      AND CASE WHEN json_valid(q.form) THEN (
        json_extract(q.form, '$.form.kind') IN ('confirm_outcomes', 'approve_planning_set')
        OR (NEW.type = 'question.withdrawn' AND json_type(q.form, '$.ready_with_gaps') = 'object')
      ) ELSE 0 END))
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
) BEGIN
  INSERT INTO workflow_event_summary (item_id, last_shape_change_seq) VALUES (NEW.item_id, NEW.seq)
  ON CONFLICT(item_id) DO UPDATE SET last_shape_change_seq = max(last_shape_change_seq, excluded.last_shape_change_seq);
END;
--> statement-breakpoint
DROP TRIGGER workflow_question_form_summary;
--> statement-breakpoint
-- Form updates may promote a historic event into a planning request, but
-- must never erase or lower a cursor that was already recorded.
CREATE TRIGGER workflow_question_form_summary AFTER UPDATE OF form ON questions
WHEN CASE WHEN json_valid(NEW.form) THEN (
  json_extract(NEW.form, '$.form.kind') IN ('confirm_outcomes', 'approve_planning_set')
  OR json_type(NEW.form, '$.ready_with_gaps') = 'object'
) ELSE 0 END BEGIN
  UPDATE workflow_event_summary SET
    last_planning_change_seq = max(last_planning_change_seq, coalesce((
      SELECT max(e.seq) FROM events e WHERE e.item_id = NEW.item_id
        AND json_extract(e.data, '$.question_id') = NEW.id
        AND (e.type IN ('question.asked', 'question.answered')
          AND json_extract(NEW.form, '$.form.kind') IN ('confirm_outcomes', 'approve_planning_set')
          OR e.type = 'question.withdrawn')
    ), 0)),
    last_shape_change_seq = max(last_shape_change_seq, coalesce((
      SELECT max(e.seq) FROM events e WHERE e.item_id = NEW.item_id
        AND json_extract(e.data, '$.question_id') = NEW.id
        AND (e.type IN ('question.asked', 'question.answered')
          AND json_extract(NEW.form, '$.form.kind') IN ('confirm_outcomes', 'approve_planning_set')
          OR e.type = 'question.withdrawn')
    ), 0))
  WHERE item_id = NEW.item_id;
END;
