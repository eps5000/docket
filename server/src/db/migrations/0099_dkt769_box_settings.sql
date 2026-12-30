CREATE TABLE box_project_settings (
  id text PRIMARY KEY NOT NULL,
  machine_id text NOT NULL REFERENCES worker_machines(id) ON DELETE CASCADE,
  project_key text NOT NULL REFERENCES projects(key) ON DELETE CASCADE,
  settings_json text NOT NULL CHECK(json_valid(settings_json)),
  version integer NOT NULL
);--> statement-breakpoint
CREATE UNIQUE INDEX box_project_machine_key ON box_project_settings(machine_id,project_key);--> statement-breakpoint
CREATE TRIGGER box_project_deleted AFTER UPDATE OF deleted_at ON projects WHEN NEW.deleted_at IS NOT NULL BEGIN
  DELETE FROM box_project_settings WHERE project_key=NEW.key;
END;--> statement-breakpoint
ALTER TABLE worker_boxes ADD COLUMN resolved_settings_json text;
