CREATE TABLE `tr_exercise_attempts` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`organizationId` integer NOT NULL,
	`courseId` integer NOT NULL,
	`moduleId` integer NOT NULL,
	`userId` integer NOT NULL,
	`score` integer NOT NULL,
	`passed` integer DEFAULT false NOT NULL,
	`seconds` integer DEFAULT 0 NOT NULL,
	`results` text DEFAULT '[]' NOT NULL,
	`createdAt` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `tr_ex_user_idx` ON `tr_exercise_attempts` (`organizationId`,`courseId`,`userId`);--> statement-breakpoint
CREATE INDEX `tr_ex_module_idx` ON `tr_exercise_attempts` (`moduleId`,`userId`);--> statement-breakpoint
ALTER TABLE `tr_modules` ADD `exercise` text DEFAULT '' NOT NULL;