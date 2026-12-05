CREATE TABLE "kelpie_connection" (
	"workspace_id" text PRIMARY KEY NOT NULL,
	"base_url" text NOT NULL,
	"sealed_key" text,
	"key_last_four" text,
	"status" text NOT NULL,
	"kelpie_workspace_id" text,
	"kelpie_workspace_name" text,
	"last_failure" text,
	"last_checked_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "kelpie_connection_status_check" CHECK (status in ('working', 'failing', 'disconnected')),
	CONSTRAINT "kelpie_connection_key_check" CHECK (("kelpie_connection"."status" = 'disconnected') = ("kelpie_connection"."sealed_key" is null)),
	CONSTRAINT "kelpie_connection_last_four_check" CHECK (("kelpie_connection"."sealed_key" is null) = ("kelpie_connection"."key_last_four" is null)),
	CONSTRAINT "kelpie_connection_last_four_length_check" CHECK (key_last_four is null or length(key_last_four) = 4),
	CONSTRAINT "kelpie_connection_kelpie_workspace_check" CHECK (("kelpie_connection"."kelpie_workspace_id" is null) = ("kelpie_connection"."kelpie_workspace_name" is null))
);
--> statement-breakpoint
ALTER TABLE "kelpie_connection" ADD CONSTRAINT "kelpie_connection_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE restrict ON UPDATE no action;