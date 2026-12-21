-- A known session can span projects in one quarter. Existing keys remain unique.
DROP INDEX usage_slots_session_quarter;--> statement-breakpoint
CREATE UNIQUE INDEX usage_slots_session_quarter_project ON usage_slots (session_id, quarter_start, project_key);--> statement-breakpoint
-- Seek directly to the next response even when all timestamps are identical.
CREATE INDEX usage_turns_slot_source ON usage_turns (session_id, project_key, at, key);--> statement-breakpoint
-- Keep chat-related responses excluded by the legacy pricing reader. These
-- remain attributable to a project and can be reclassified as evidence changes.
CREATE TABLE usage_chat_logs (
 key text PRIMARY KEY NOT NULL,
 project_key text NOT NULL REFERENCES projects(key) ON DELETE CASCADE,
 item_id text REFERENCES items(id) ON DELETE SET NULL,
 link text NOT NULL, client text NOT NULL, session_id text NOT NULL,
 at text NOT NULL, workspace text NOT NULL, model text,
 fresh_input integer NOT NULL DEFAULT 0, cached_input integer NOT NULL DEFAULT 0,
 cache_write integer NOT NULL DEFAULT 0, cache_write_1h integer NOT NULL DEFAULT 0,
 output integer NOT NULL DEFAULT 0, received_at text NOT NULL
);--> statement-breakpoint
CREATE INDEX usage_chat_logs_session ON usage_chat_logs(session_id, at, key);--> statement-breakpoint
CREATE INDEX usage_turns_chat_page ON usage_turns(session_id, at, key);--> statement-breakpoint
ALTER TABLE usage_slots ADD COLUMN ambiguous_responses integer NOT NULL DEFAULT 0;--> statement-breakpoint
ALTER TABLE usage_slots ADD COLUMN ambiguous_fresh_input integer NOT NULL DEFAULT 0;--> statement-breakpoint
ALTER TABLE usage_slots ADD COLUMN ambiguous_cached_input integer NOT NULL DEFAULT 0;--> statement-breakpoint
ALTER TABLE usage_slots ADD COLUMN ambiguous_cache_write integer NOT NULL DEFAULT 0;--> statement-breakpoint
ALTER TABLE usage_slots ADD COLUMN ambiguous_output integer NOT NULL DEFAULT 0;
