ALTER TABLE decision_records ADD COLUMN agent_version INTEGER NOT NULL DEFAULT 1;--> statement-breakpoint
UPDATE decision_records SET agent_version = version;
