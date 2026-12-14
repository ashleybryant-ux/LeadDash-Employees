ALTER TABLE `tr_courses` ADD `openEnroll` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `tr_courses` ADD `sopIds` text DEFAULT '[]' NOT NULL;--> statement-breakpoint
ALTER TABLE `tr_progress` ADD `seconds` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `tr_progress` ADD `watchSeconds` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `tr_progress` ADD `quizTries` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `tr_progress` ADD `quizFirstRight` integer;