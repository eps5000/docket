ALTER TABLE `runs` ADD `resume_token_digest` text;--> statement-breakpoint
CREATE TRIGGER `dkt396_revoke_run_resume` AFTER UPDATE OF `state` ON `runs`
WHEN NEW.state NOT IN ('open', 'needs_input', 'parked') AND NEW.resume_token_digest IS NOT NULL
BEGIN
  UPDATE `runs` SET `resume_token_digest` = NULL WHERE `id` = NEW.id;
END;
