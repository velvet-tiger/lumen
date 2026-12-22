-- Siblings never share a sort key, and a key is at most 64 characters (ADR-0012).
-- The unique constraint is deferrable, checked at the end of each statement, so one
-- statement can give a parent's pages fresh keys. Drizzle cannot declare that, so it is written here.
ALTER TABLE "page_tree" DROP CONSTRAINT "page_tree_sort_key_check";--> statement-breakpoint
ALTER TABLE "page_tree" ADD CONSTRAINT "page_tree_sibling_sort_key_unique" UNIQUE NULLS NOT DISTINCT("workspace_id","parent_id","sort_key") DEFERRABLE INITIALLY IMMEDIATE;--> statement-breakpoint
ALTER TABLE "page_tree" ADD CONSTRAINT "page_tree_sort_key_check" CHECK (sort_key ~ '^[0-9a-z]*[1-9a-z]$' and length(sort_key) <= 64);