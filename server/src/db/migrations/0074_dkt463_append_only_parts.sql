ALTER TABLE shared_parts ADD COLUMN append_only integer NOT NULL DEFAULT 0;--> statement-breakpoint
UPDATE shared_parts SET append_only = 1 WHERE project_key = 'DKT' AND key = 'model:Dkt398ApiCompat';
