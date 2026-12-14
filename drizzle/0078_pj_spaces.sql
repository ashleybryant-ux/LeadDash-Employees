CREATE TABLE `pj_space_members` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`organizationId` integer NOT NULL,
	`spaceId` integer NOT NULL,
	`userId` integer NOT NULL,
	`createdAt` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `pj_space_members_uq` ON `pj_space_members` (`spaceId`,`userId`);--> statement-breakpoint
CREATE INDEX `pj_space_members_org_idx` ON `pj_space_members` (`organizationId`);--> statement-breakpoint
CREATE TABLE `pj_spaces` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`organizationId` integer NOT NULL,
	`name` text NOT NULL,
	`color` text DEFAULT '#0d3b2e' NOT NULL,
	`private` integer DEFAULT false NOT NULL,
	`sort` integer DEFAULT 0 NOT NULL,
	`createdBy` text DEFAULT '' NOT NULL,
	`createdAt` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `pj_spaces_org_idx` ON `pj_spaces` (`organizationId`);--> statement-breakpoint
ALTER TABLE `pj_folders` ADD `spaceId` integer;