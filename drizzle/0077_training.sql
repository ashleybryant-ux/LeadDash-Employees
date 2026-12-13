CREATE TABLE `tr_courses` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`organizationId` integer NOT NULL,
	`title` text NOT NULL,
	`blurb` text DEFAULT '' NOT NULL,
	`word` text DEFAULT '' NOT NULL,
	`color` text DEFAULT '#0d3b2e' NOT NULL,
	`trainerUserId` integer,
	`position` integer DEFAULT 0 NOT NULL,
	`archived` integer DEFAULT false NOT NULL,
	`createdBy` text DEFAULT '' NOT NULL,
	`createdAt` integer NOT NULL,
	`updatedAt` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `tr_courses_org_idx` ON `tr_courses` (`organizationId`,`archived`);--> statement-breakpoint
CREATE TABLE `tr_enrollments` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`organizationId` integer NOT NULL,
	`courseId` integer NOT NULL,
	`userId` integer NOT NULL,
	`createdAt` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `tr_enrollments_unique` ON `tr_enrollments` (`courseId`,`userId`);--> statement-breakpoint
CREATE TABLE `tr_modules` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`organizationId` integer NOT NULL,
	`courseId` integer NOT NULL,
	`position` integer DEFAULT 0 NOT NULL,
	`title` text NOT NULL,
	`summary` text DEFAULT '' NOT NULL,
	`videoUrl` text DEFAULT '' NOT NULL,
	`steps` text DEFAULT '[]' NOT NULL,
	`quiz` text DEFAULT '' NOT NULL,
	`practice` text DEFAULT '' NOT NULL,
	`createdAt` integer NOT NULL,
	`updatedAt` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `tr_modules_course_idx` ON `tr_modules` (`organizationId`,`courseId`,`position`);--> statement-breakpoint
CREATE TABLE `tr_progress` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`organizationId` integer NOT NULL,
	`moduleId` integer NOT NULL,
	`userId` integer NOT NULL,
	`lessonDoneAt` integer,
	`quizPassedAt` integer,
	`practiceText` text DEFAULT '' NOT NULL,
	`practiceAt` integer,
	`stage` text DEFAULT 'none' NOT NULL,
	`signedBy` text DEFAULT '' NOT NULL,
	`signedAt` integer,
	`updatedAt` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `tr_progress_unique` ON `tr_progress` (`moduleId`,`userId`);--> statement-breakpoint
CREATE INDEX `tr_progress_org_idx` ON `tr_progress` (`organizationId`,`userId`);