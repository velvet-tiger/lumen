CREATE TABLE "record_tag" (
	"record_id" text NOT NULL,
	"tag_id" text NOT NULL,
	"workspace_id" text NOT NULL,
	CONSTRAINT "record_tag_pkey" PRIMARY KEY("record_id","tag_id")
);
--> statement-breakpoint
CREATE TABLE "tag" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"name" text NOT NULL,
	"archived_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tag_id_workspace_id_unique" UNIQUE("id","workspace_id"),
	CONSTRAINT "tag_name_check" CHECK (name = btrim(name) and length(name) between 1 and 80)
);
--> statement-breakpoint
ALTER TABLE "record_tag" ADD CONSTRAINT "record_tag_record_fk" FOREIGN KEY ("record_id","workspace_id") REFERENCES "public"."record"("id","workspace_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "record_tag" ADD CONSTRAINT "record_tag_tag_fk" FOREIGN KEY ("tag_id","workspace_id") REFERENCES "public"."tag"("id","workspace_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tag" ADD CONSTRAINT "tag_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "record_tag_tag_id_idx" ON "record_tag" USING btree ("tag_id");--> statement-breakpoint
CREATE UNIQUE INDEX "tag_workspace_id_name_unique" ON "tag" USING btree ("workspace_id",lower("name"));