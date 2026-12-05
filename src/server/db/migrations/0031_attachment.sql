CREATE TABLE "attachment" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"record_id" text NOT NULL,
	"file_name" text NOT NULL,
	"content_type" text NOT NULL,
	"size_bytes" bigint NOT NULL,
	"sha256" text NOT NULL,
	"storage_key" text NOT NULL,
	"actor_kind" text NOT NULL,
	"actor_account_id" text,
	"actor_credential_id" text,
	"surface" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "attachment_storage_key_unique" UNIQUE("storage_key"),
	CONSTRAINT "attachment_file_name_check" CHECK (length(file_name) between 1 and 255),
	CONSTRAINT "attachment_content_type_check" CHECK (length(content_type) between 1 and 255),
	CONSTRAINT "attachment_size_bytes_check" CHECK (size_bytes >= 0),
	CONSTRAINT "attachment_sha256_check" CHECK (sha256 ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "attachment_actor_kind_check" CHECK (actor_kind in ('account', 'api_key', 'oauth_grant', 'operator')),
	CONSTRAINT "attachment_surface_check" CHECK (surface in ('ui', 'api', 'mcp', 'cli'))
);
--> statement-breakpoint
ALTER TABLE "attachment" ADD CONSTRAINT "attachment_record_fk" FOREIGN KEY ("record_id","workspace_id") REFERENCES "public"."record"("id","workspace_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "attachment_record_idx" ON "attachment" USING btree ("record_id","workspace_id","created_at");