CREATE TABLE `workflow_cutover_disagreements` (
	`item_id` text PRIMARY KEY NOT NULL,
	`stored_status` text NOT NULL,
	`computed_status` text NOT NULL,
	FOREIGN KEY (`item_id`) REFERENCES `items`(`id`) ON UPDATE no action ON DELETE cascade
);
