CREATE TABLE `agent_skills` (
	`id` text PRIMARY KEY NOT NULL,
	`organization_id` text NOT NULL,
	`agent_id` text NOT NULL,
	`slug` text NOT NULL,
	`title` text NOT NULL,
	`description` text NOT NULL,
	`body` text NOT NULL,
	`status` text DEFAULT 'active' NOT NULL,
	`authored_by` text DEFAULT 'agent' NOT NULL,
	`created_by` text,
	`last_used_at` integer,
	`archived_at` integer,
	`created_at` integer DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)) NOT NULL,
	`updated_at` integer DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)) NOT NULL,
	FOREIGN KEY (`organization_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`agent_id`) REFERENCES `agents`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`created_by`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `agent_skills_agent_id_slug_uidx` ON `agent_skills` (`agent_id`,`slug`);--> statement-breakpoint
CREATE INDEX `agent_skills_agent_id_status_idx` ON `agent_skills` (`agent_id`,`status`);--> statement-breakpoint
CREATE INDEX `agent_skills_organization_id_idx` ON `agent_skills` (`organization_id`);