CREATE TABLE "page_tree" (
	"record_id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"parent_id" text,
	"sort_key" text NOT NULL,
	CONSTRAINT "page_tree_not_own_parent_check" CHECK (parent_id is null or parent_id <> record_id),
	CONSTRAINT "page_tree_sort_key_check" CHECK (sort_key ~ '^[0-9a-z]*[1-9a-z]$')
);
--> statement-breakpoint
ALTER TABLE "page_tree" ADD CONSTRAINT "page_tree_record_fk" FOREIGN KEY ("record_id","workspace_id") REFERENCES "public"."record"("id","workspace_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "page_tree" ADD CONSTRAINT "page_tree_parent_fk" FOREIGN KEY ("parent_id","workspace_id") REFERENCES "public"."record"("id","workspace_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "page_tree_parent_id_idx" ON "page_tree" USING btree ("parent_id");--> statement-breakpoint
CREATE INDEX "page_tree_workspace_id_idx" ON "page_tree" USING btree ("workspace_id");