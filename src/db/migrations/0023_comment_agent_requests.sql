-- D68: a review thread root can carry an "agent request" — a person who may
-- edit the document asks an agent to deal with the thread, and the thread then
-- shows whether an agent has seen and answered it. Roots only; all columns are
-- nullable, so this is purely additive (no backfill). HAND-WRITTEN like
-- 0019+: ADD COLUMN with a column CHECK, as 0015 did.
ALTER TABLE `comments` ADD `agent_state` text CHECK (`agent_state` IS NULL OR `agent_state` IN ('requested','seen','answered'));--> statement-breakpoint
ALTER TABLE `comments` ADD `agent_requested_by` text;--> statement-breakpoint
ALTER TABLE `comments` ADD `agent_requested_at` text;--> statement-breakpoint
ALTER TABLE `comments` ADD `agent_principal_id` text;--> statement-breakpoint
ALTER TABLE `comments` ADD `agent_name` text;--> statement-breakpoint
ALTER TABLE `comments` ADD `agent_seen_at` text;
