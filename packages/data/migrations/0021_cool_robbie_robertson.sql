ALTER TABLE `agent_webhook_endpoints` ADD `last_rejected_at` integer;--> statement-breakpoint
ALTER TABLE `agent_webhook_endpoints` ADD `last_rejection_reason` text;