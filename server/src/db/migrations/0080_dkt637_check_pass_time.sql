ALTER TABLE `agent_checks` ADD `pass_evidence_at` text;--> statement-breakpoint
-- Only exact audit events can date an existing assertion. A check with no such
-- event remains undated and must be reasserted with evidence after Build.
UPDATE `agent_checks`
SET `pass_evidence_at` = (
  SELECT e.at FROM events e
  WHERE e.item_id = agent_checks.item_id
    AND (
      (e.type = 'check.updated'
        AND json_extract(e.data, '$.check_id') = agent_checks.id
        AND json_extract(e.data, '$.state.new') = 'pass')
      OR (e.type = 'checks.updated'
        AND (
          json_extract(e.data, '$.changed."' || agent_checks.id || '".state') = 'pass'
          OR trim(coalesce(json_extract(e.data, '$.changed."' || agent_checks.id || '".evidence'), '')) <> ''
        ))
    )
  ORDER BY e.seq DESC LIMIT 1
)
WHERE state = 'pass' AND evidence IS NOT NULL AND trim(evidence) <> '';--> statement-breakpoint
-- A never-edited row still has the exact creation assertion time.
UPDATE `agent_checks` SET `pass_evidence_at` = created_at
WHERE state = 'pass' AND evidence IS NOT NULL AND trim(evidence) <> ''
  AND pass_evidence_at IS NULL AND version = 1;
