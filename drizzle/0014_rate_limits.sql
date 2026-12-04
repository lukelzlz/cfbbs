-- Rate-limit counters: one row per (scope, subject, window). Replaces the
-- rl:v1:* Workers KV keys, which capped the whole site at 1,000 writes/day.
CREATE TABLE `rate_limits` (
	`scope` text NOT NULL,
	`subject` text NOT NULL,
	`window_start` integer NOT NULL,
	`count` integer NOT NULL,
	`expires_at` integer NOT NULL,
	PRIMARY KEY(`scope`, `subject`, `window_start`)
);
--> statement-breakpoint
CREATE INDEX `rate_limits_expiry_index` ON `rate_limits` (`expires_at`);
