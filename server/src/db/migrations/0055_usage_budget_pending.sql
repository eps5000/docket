CREATE TABLE `usage_budget_pending` (
  `run_id` text PRIMARY KEY NOT NULL REFERENCES `runs`(`id`) ON DELETE CASCADE
);
