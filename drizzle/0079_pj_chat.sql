CREATE TABLE `pj_chat` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`organizationId` integer NOT NULL,
	`listId` integer,
	`userId` integer NOT NULL,
	`authorName` text NOT NULL,
	`body` text NOT NULL,
	`createdAt` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `pj_chat_list_idx` ON `pj_chat` (`organizationId`,`listId`);