PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_org_billing` (
	`organization_id` text PRIMARY KEY NOT NULL,
	`balance_micro_usd` integer DEFAULT 0 NOT NULL,
	`daily_cap_micro_usd` integer,
	`markup_bps` integer DEFAULT 12500 NOT NULL,
	`voice_enabled` integer DEFAULT true NOT NULL,
	`status` text DEFAULT 'active' NOT NULL,
	`created_at` integer DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)) NOT NULL,
	`updated_at` integer DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)) NOT NULL,
	FOREIGN KEY (`organization_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
INSERT INTO `__new_org_billing`("organization_id", "balance_micro_usd", "daily_cap_micro_usd", "markup_bps", "voice_enabled", "status", "created_at", "updated_at") SELECT "organization_id", "balance_micro_usd", "daily_cap_micro_usd", "markup_bps", "voice_enabled", "status", "created_at", "updated_at" FROM `org_billing`;--> statement-breakpoint
DROP TABLE `org_billing`;--> statement-breakpoint
ALTER TABLE `__new_org_billing` RENAME TO `org_billing`;--> statement-breakpoint
PRAGMA foreign_keys=ON;
