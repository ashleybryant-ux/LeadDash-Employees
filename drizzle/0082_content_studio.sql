CREATE TABLE `studio_clients` (
	`id` text PRIMARY KEY NOT NULL,
	`data` text NOT NULL,
	`createdAt` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `studio_connections` (
	`id` text PRIMARY KEY NOT NULL,
	`locationId` text NOT NULL,
	`userId` text NOT NULL,
	`app` text NOT NULL,
	`data` text NOT NULL,
	`createdAt` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `studio_connections_loc_idx` ON `studio_connections` (`locationId`);--> statement-breakpoint
CREATE INDEX `studio_connections_user_idx` ON `studio_connections` (`locationId`,`userId`);--> statement-breakpoint
CREATE TABLE `studio_practices` (
	`locationId` text PRIMARY KEY NOT NULL,
	`data` text NOT NULL,
	`updatedAt` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `studio_refresh` (
	`hash` text PRIMARY KEY NOT NULL,
	`connectionId` text NOT NULL,
	`exp` integer NOT NULL,
	`usedAt` integer
);
--> statement-breakpoint
CREATE INDEX `studio_refresh_conn_idx` ON `studio_refresh` (`connectionId`);