CREATE TABLE `apple_tokens` (
	`user_id` text NOT NULL,
	`apple_id` text NOT NULL,
	`client` text NOT NULL,
	`refresh_token` text,
	`updated_at` integer DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)) NOT NULL,
	PRIMARY KEY(`user_id`, `apple_id`, `client`),
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade
);
