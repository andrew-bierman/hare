CREATE TABLE `provider_keys` (
	`id` text PRIMARY KEY NOT NULL,
	`organization_id` text NOT NULL,
	`provider` text NOT NULL,
	`ciphertext` text NOT NULL,
	`iv` text NOT NULL,
	`last4` text NOT NULL,
	`status` text DEFAULT 'active' NOT NULL,
	`created_by` text,
	`created_at` integer DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)) NOT NULL,
	`updated_at` integer DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)) NOT NULL,
	FOREIGN KEY (`organization_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`created_by`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `provider_keys_organization_provider_uidx` ON `provider_keys` (`organization_id`,`provider`);--> statement-breakpoint
CREATE INDEX `provider_keys_organization_id_idx` ON `provider_keys` (`organization_id`);--> statement-breakpoint
ALTER TABLE `org_billing` ADD `byok_fee_bps` integer DEFAULT 1000 NOT NULL;--> statement-breakpoint
ALTER TABLE `org_billing` ADD `byok_fee_floor_micro_usd` integer DEFAULT 1000 NOT NULL;