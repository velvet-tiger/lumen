CREATE TABLE "record" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"type" text NOT NULL,
	"title" text NOT NULL,
	"slug" text NOT NULL,
	"status" text NOT NULL,
	"owner_id" text,
	"body" text NOT NULL,
	"fields" jsonb NOT NULL,
	"classification" text,
	"review_by" date,
	"revision" integer NOT NULL,
	"archived_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "record_workspace_id_type_slug_unique" UNIQUE("workspace_id","type","slug"),
	CONSTRAINT "record_title_check" CHECK (length(btrim(title)) > 0),
	CONSTRAINT "record_slug_check" CHECK (slug ~ '^[a-z0-9]+(?:-[a-z0-9]+)*$'),
	CONSTRAINT "record_classification_check" CHECK (classification is null or classification in ('none', 'internal', 'personal_information', 'health_information')),
	CONSTRAINT "record_fields_check" CHECK (jsonb_typeof(fields) = 'object'),
	CONSTRAINT "record_revision_check" CHECK (revision >= 1)
);
--> statement-breakpoint
ALTER TABLE "record" ADD CONSTRAINT "record_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "record" ADD CONSTRAINT "record_owner_id_record_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."record"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "record_workspace_id_type_idx" ON "record" USING btree ("workspace_id","type");--> statement-breakpoint
CREATE INDEX "record_owner_id_idx" ON "record" USING btree ("owner_id");--> statement-breakpoint
CREATE INDEX "record_review_by_idx" ON "record" USING btree ("review_by");--> statement-breakpoint
CREATE INDEX "record_status_idx" ON "record" USING btree ("status");