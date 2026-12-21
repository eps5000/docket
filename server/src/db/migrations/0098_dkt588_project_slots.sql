-- A known session can span projects in one quarter. Existing keys remain unique.
DROP INDEX usage_slots_session_quarter;--> statement-breakpoint
CREATE UNIQUE INDEX usage_slots_session_quarter_project ON usage_slots (session_id, quarter_start, project_key);--> statement-breakpoint
-- Seek directly to the next response even when all timestamps are identical.
CREATE INDEX usage_turns_slot_source ON usage_turns (session_id, project_key, at, key);
