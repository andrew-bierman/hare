CREATE TABLE `workflow_runs` (
	`id` text PRIMARY KEY NOT NULL,
	`organization_id` text NOT NULL,
	`agent_id` text NOT NULL,
	`user_id` text NOT NULL,
	`steps` text NOT NULL,
	`results` text NOT NULL,
	`status` text DEFAULT 'queued' NOT NULL,
	`current_step_id` text,
	`approval_answer` integer,
	`error` text,
	`created_at` integer DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)) NOT NULL,
	`updated_at` integer DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)) NOT NULL,
	FOREIGN KEY (`organization_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`agent_id`) REFERENCES `agents`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `workflow_runs_organization_id_idx` ON `workflow_runs` (`organization_id`);--> statement-breakpoint
CREATE INDEX `workflow_runs_agent_id_idx` ON `workflow_runs` (`agent_id`);--> statement-breakpoint
CREATE INDEX `workflow_runs_user_id_idx` ON `workflow_runs` (`user_id`);--> statement-breakpoint
CREATE INDEX `workflow_runs_updated_at_idx` ON `workflow_runs` (`updated_at`);