-- DKT-306: an item can hold several open questions. Adds columns and relaxes two unique
-- indexes; the only existing value it fills in is the relay each answer went with.
ALTER TABLE `questions` ADD `reach` text CONSTRAINT "questions_reach" CHECK ("reach" IS NULL OR "reach" IN ('ticket', 'epic', 'project', 'all'));--> statement-breakpoint
ALTER TABLE `questions` ADD `rule` text;--> statement-breakpoint
ALTER TABLE `questions` ADD `rule_replaces` text;--> statement-breakpoint
ALTER TABLE `questions` ADD `waits_for` text;--> statement-breakpoint
ALTER TABLE `questions` ADD `replaces_id` text REFERENCES `questions`(`id`) ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE `questions` ADD `agreed` text;--> statement-breakpoint
ALTER TABLE `questions` ADD `discussion_at` text;--> statement-breakpoint
ALTER TABLE `questions` ADD `discussion_text` text;--> statement-breakpoint
ALTER TABLE `questions` ADD `answer_ready_at` text;--> statement-breakpoint
ALTER TABLE `questions` ADD `answer_reach` text CONSTRAINT "questions_answer_reach" CHECK ("answer_reach" IS NULL OR "answer_reach" IN ('ticket', 'epic', 'project', 'all'));--> statement-breakpoint
ALTER TABLE `questions` ADD `decision_id` text REFERENCES `decision_records`(`id`) ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE `questions` ADD `relay_id` text REFERENCES `question_relays`(`id`) ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE `questions` ADD `revision` integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE `packets` ADD `discussion_at` text;--> statement-breakpoint
ALTER TABLE `packets` ADD `discussion_text` text;--> statement-breakpoint
ALTER TABLE `packets` ADD `agreed` text;--> statement-breakpoint
ALTER TABLE `decision_records` ADD `question_id` text REFERENCES `questions`(`id`) ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE `decision_records` ADD `all_projects` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
-- Same name: two reads ask for this index by name.
DROP INDEX `questions_one_open`;--> statement-breakpoint
CREATE INDEX `questions_one_open` ON `questions` (`item_id`) WHERE "answered_at" IS NULL AND "withdrawn_at" IS NULL;--> statement-breakpoint
DROP INDEX `question_relays_question_coordinator`;--> statement-breakpoint
CREATE INDEX `question_relays_question_coordinator` ON `question_relays` (`question_id`,`coordinator`);--> statement-breakpoint
-- The relay of the answer a question has now: the newest that isn't withdrawn. A question
-- without an answer names none. Neither does one whose relays are all withdrawn: undoing an
-- answer deletes its relay and the next answer gets a pending one, so a withdrawn relay never
-- belongs to the current answer.
UPDATE `questions` SET `relay_id` = (
  SELECT r.`id` FROM `question_relays` r
  WHERE r.`question_id` = `questions`.`id` AND r.`state` <> 'withdrawn'
  ORDER BY r.`created_at` DESC, r.`id` DESC LIMIT 1
) WHERE `answered_at` IS NOT NULL;
