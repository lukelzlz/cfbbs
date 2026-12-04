-- Public home stats are denormalized on threads so the home query no longer
-- runs two correlated subqueries per row. `post_count` / `last_activity_at`
-- stay untouched: they include private/hidden/first posts and are not used by
-- the public home query.
ALTER TABLE `threads` ADD COLUMN `public_reply_count` integer NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE `threads` ADD COLUMN `public_last_activity_at` text;
--> statement-breakpoint
UPDATE `threads`
SET
	`public_reply_count` = (
		SELECT COUNT(*)
		FROM `posts`
		WHERE `posts`.`thread_id` = `threads`.`id`
			AND `posts`.`id` != `threads`.`first_post_id`
			AND `posts`.`visibility` = 'public'
			AND `posts`.`state` = 'published'
	),
	`public_last_activity_at` = (
		SELECT MAX(`posts`.`published_at`)
		FROM `posts`
		WHERE `posts`.`thread_id` = `threads`.`id`
			AND `posts`.`visibility` = 'public'
			AND `posts`.`state` = 'published'
	);
--> statement-breakpoint
CREATE INDEX `threads_board_public_activity_index` ON `threads` (`board_id`, `is_pinned`, `public_last_activity_at`);
