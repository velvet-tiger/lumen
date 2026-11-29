-- Reordered by hand: the record (id, workspace_id) unique constraint must exist
-- before record_link_source_fk can reference it. drizzle-kit put it last.
ALTER TABLE "record" ADD CONSTRAINT "record_id_workspace_id_unique" UNIQUE("id","workspace_id");--> statement-breakpoint
CREATE TABLE "record_link" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"source_id" text NOT NULL,
	"target_id" text NOT NULL,
	"kind" text NOT NULL,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text,
	CONSTRAINT "record_link_source_id_target_id_kind_unique" UNIQUE("source_id","target_id","kind"),
	CONSTRAINT "record_link_not_self_check" CHECK (source_id <> target_id),
	CONSTRAINT "record_link_kind_check" CHECK (kind ~ '^[a-z][a-z_]*$'),
	CONSTRAINT "record_link_note_check" CHECK (note is null or length(note) between 1 and 500)
);
--> statement-breakpoint
ALTER TABLE "record_link" ADD CONSTRAINT "record_link_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "record_link" ADD CONSTRAINT "record_link_target_id_record_id_fk" FOREIGN KEY ("target_id") REFERENCES "public"."record"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "record_link" ADD CONSTRAINT "record_link_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "record_link" ADD CONSTRAINT "record_link_source_fk" FOREIGN KEY ("source_id","workspace_id") REFERENCES "public"."record"("id","workspace_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "record_link_target_id_idx" ON "record_link" USING btree ("target_id");