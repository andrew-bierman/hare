ALTER TABLE `model_catalog` ADD `max_output_tokens` integer;--> statement-breakpoint
ALTER TABLE `model_catalog` ADD `supports_vision` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `model_catalog` ADD `supports_structured_output` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `model_catalog` ADD `supports_reasoning` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `model_catalog` ADD `cache_write` integer;