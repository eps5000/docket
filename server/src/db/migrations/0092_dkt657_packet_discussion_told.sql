-- DKT-657: when the agent was told that the owner wants to discuss this review (once), as
-- questions.discussion_told_at (0089) is for a question; cleared when the talk ends.
ALTER TABLE `packets` ADD `discussion_told_at` text;
