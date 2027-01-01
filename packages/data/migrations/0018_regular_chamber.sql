CREATE TABLE `agent_instances` (
	`name` text PRIMARY KEY NOT NULL,
	`agent_id` text NOT NULL,
	`organization_id` text NOT NULL,
	`user_id` text NOT NULL,
	`created_at` integer DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)) NOT NULL
);
--> statement-breakpoint
CREATE INDEX `agent_instances_agent_id_idx` ON `agent_instances` (`agent_id`);--> statement-breakpoint
CREATE INDEX `agent_instances_organization_id_idx` ON `agent_instances` (`organization_id`);--> statement-breakpoint
CREATE INDEX `agent_instances_user_id_idx` ON `agent_instances` (`user_id`);