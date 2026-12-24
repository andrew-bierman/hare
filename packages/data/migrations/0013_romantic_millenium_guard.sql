CREATE TABLE `content_reports` (
	`id` text PRIMARY KEY NOT NULL,
	`organization_id` text NOT NULL,
	`reporter_id` text,
	`conversation_id` text NOT NULL,
	`message_id` text NOT NULL,
	`reason` text NOT NULL,
	`details` text,
	`status` text DEFAULT 'open' NOT NULL,
	`created_at` integer DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)) NOT NULL,
	FOREIGN KEY (`organization_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`reporter_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `content_reports_organization_id_idx` ON `content_reports` (`organization_id`);--> statement-breakpoint
CREATE INDEX `content_reports_conversation_id_idx` ON `content_reports` (`conversation_id`);--> statement-breakpoint
CREATE INDEX `content_reports_message_id_idx` ON `content_reports` (`message_id`);