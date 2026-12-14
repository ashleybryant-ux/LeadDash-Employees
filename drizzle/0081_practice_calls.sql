CREATE TABLE `tr_calls` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`organizationId` integer NOT NULL,
	`moduleId` integer NOT NULL,
	`courseId` integer NOT NULL,
	`userId` integer NOT NULL,
	`status` text DEFAULT 'live' NOT NULL,
	`setup` text DEFAULT '{}' NOT NULL,
	`turns` text DEFAULT '[]' NOT NULL,
	`seconds` integer DEFAULT 0 NOT NULL,
	`talkSeconds` integer DEFAULT 0 NOT NULL,
	`longestSeconds` integer DEFAULT 0 NOT NULL,
	`questions` integer DEFAULT 0 NOT NULL,
	`booked` integer DEFAULT false NOT NULL,
	`score` integer DEFAULT 0 NOT NULL,
	`skills` text DEFAULT '[]' NOT NULL,
	`well` text DEFAULT '[]' NOT NULL,
	`work` text DEFAULT '[]' NOT NULL,
	`audioUrl` text DEFAULT '' NOT NULL,
	`startedAt` integer NOT NULL,
	`createdAt` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `tr_calls_user_idx` ON `tr_calls` (`organizationId`,`courseId`,`userId`);--> statement-breakpoint
CREATE INDEX `tr_calls_module_idx` ON `tr_calls` (`moduleId`,`userId`);--> statement-breakpoint
ALTER TABLE `tr_modules` ADD `call` text DEFAULT '' NOT NULL;