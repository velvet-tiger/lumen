CREATE TABLE "idempotency_key" (
	"credential_id" text NOT NULL,
	"key" text NOT NULL,
	"operation" text NOT NULL,
	"arguments_hash" text NOT NULL,
	"record_id" text NOT NULL,
	"workspace_id" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "idempotency_key_pkey" PRIMARY KEY("credential_id","key"),
	CONSTRAINT "idempotency_key_key_check" CHECK (length(key) between 1 and 200),
	CONSTRAINT "idempotency_key_operation_check" CHECK (operation in ('record.create')),
	CONSTRAINT "idempotency_key_arguments_hash_check" CHECK (arguments_hash ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
CREATE TABLE "record_link_change" (
	"id" text PRIMARY KEY NOT NULL,
	"link_id" text NOT NULL,
	"record_id" text NOT NULL,
	"workspace_id" text NOT NULL,
	"target_id" text NOT NULL,
	"kind" text NOT NULL,
	"action" text NOT NULL,
	"actor_kind" text NOT NULL,
	"actor_account_id" text,
	"actor_credential_id" text,
	"surface" text NOT NULL,
	"summary" text,
	"sources" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "record_link_change_action_check" CHECK (action in ('created', 'deleted')),
	CONSTRAINT "record_link_change_actor_kind_check" CHECK (actor_kind in ('account', 'api_key', 'oauth_client', 'operator')),
	CONSTRAINT "record_link_change_surface_check" CHECK (surface in ('ui', 'api', 'mcp', 'cli')),
	CONSTRAINT "record_link_change_summary_check" CHECK (summary is null or length(summary) between 1 and 500),
	CONSTRAINT "record_link_change_sources_check" CHECK (jsonb_typeof(sources) = 'array')
);
--> statement-breakpoint
ALTER TABLE "idempotency_key" ADD CONSTRAINT "idempotency_key_credential_id_api_key_id_fk" FOREIGN KEY ("credential_id") REFERENCES "public"."api_key"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "idempotency_key" ADD CONSTRAINT "idempotency_key_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "record_link_change" ADD CONSTRAINT "record_link_change_record_fk" FOREIGN KEY ("record_id","workspace_id") REFERENCES "public"."record"("id","workspace_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idempotency_key_created_at_idx" ON "idempotency_key" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "record_link_change_record_idx" ON "record_link_change" USING btree ("record_id","workspace_id");--> statement-breakpoint
-- Hand-written from here: drizzle-kit cannot express a trigger.
--
-- Link changes are kept as written (ADR-0018), like revisions (migrations
-- 0015 and 0016). This trigger refuses every UPDATE, and every DELETE except
-- the one the source record key's cascade makes when the record itself is
-- deleted: by then the record row is gone, so the check below finds none. A
-- DELETE made while the record still exists is refused. The error carries
-- SQLSTATE 23001 (restrict_violation) and the constraint name
-- record_link_change_kept.
--
-- TRUNCATE is refused too. The function runs with a fixed search_path and
-- names its table in full, so a temporary table cannot stand in for `record`.
CREATE FUNCTION public.record_link_change_kept() RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF NOT EXISTS (SELECT 1 FROM public.record WHERE id = OLD.record_id) THEN
      RETURN OLD;
    END IF;
  END IF;

  RAISE EXCEPTION 'link changes cannot be changed, and are deleted only with their source record'
    USING ERRCODE = '23001', CONSTRAINT = 'record_link_change_kept';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER record_link_change_no_update
  BEFORE UPDATE ON record_link_change
  FOR EACH ROW EXECUTE FUNCTION public.record_link_change_kept();
--> statement-breakpoint
CREATE TRIGGER record_link_change_no_delete
  BEFORE DELETE ON record_link_change
  FOR EACH ROW EXECUTE FUNCTION public.record_link_change_kept();
--> statement-breakpoint
CREATE TRIGGER record_link_change_no_truncate
  BEFORE TRUNCATE ON record_link_change
  FOR EACH STATEMENT EXECUTE FUNCTION public.record_link_change_kept();
