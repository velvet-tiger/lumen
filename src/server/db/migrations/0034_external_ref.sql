CREATE TABLE "external_ref" (
	"id" text PRIMARY KEY NOT NULL,
	"record_id" text NOT NULL,
	"workspace_id" text NOT NULL,
	"provider" text NOT NULL,
	"object_type" text NOT NULL,
	"external_id" text NOT NULL,
	"source" text,
	"display_name" text NOT NULL,
	"summary" text,
	"url" text NOT NULL,
	"gone_at" timestamp with time zone,
	"refreshed_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text,
	CONSTRAINT "external_ref_record_item_unique" UNIQUE("record_id","provider","object_type","external_id"),
	CONSTRAINT "external_ref_provider_check" CHECK (provider ~ '^[a-z][a-z_]{0,49}$'),
	CONSTRAINT "external_ref_object_type_check" CHECK (object_type ~ '^[a-z][a-z_]{0,49}$'),
	CONSTRAINT "external_ref_external_id_check" CHECK (length(external_id) between 1 and 200),
	CONSTRAINT "external_ref_source_check" CHECK (source is null or length(source) between 1 and 200),
	CONSTRAINT "external_ref_display_name_check" CHECK (length(display_name) between 1 and 200),
	CONSTRAINT "external_ref_summary_check" CHECK (summary is null or length(summary) between 1 and 500),
	CONSTRAINT "external_ref_url_check" CHECK (url ~ '^https?://' and length(url) <= 2000)
);
--> statement-breakpoint
ALTER TABLE "record_revision" ADD COLUMN "external_refs" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "external_ref" ADD CONSTRAINT "external_ref_record_fk" FOREIGN KEY ("record_id","workspace_id") REFERENCES "public"."record"("id","workspace_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "external_ref_record_idx" ON "external_ref" USING btree ("record_id","workspace_id","created_at");--> statement-breakpoint
ALTER TABLE "record_revision" ADD CONSTRAINT "record_revision_external_refs_check" CHECK (jsonb_typeof(external_refs) = 'array');--> statement-breakpoint
-- Hand-written from here: drizzle-kit cannot express a trigger function.
--
-- Adding `external_refs` above changes no revision: a column with a constant
-- default is added without rewriting rows, so the trigger that keeps rows as
-- written does not fire. Every revision made before this one holds `[]`.
--
-- The one UPDATE the trigger allows is a redaction (migration 0029, ADR-0021).
-- It must not change the external references either, so they join the columns
-- the trigger holds equal. A redaction keeps them, as it keeps the tags: they
-- are names Lumen copied, kept so history stays a full copy (ADR-0026).
CREATE OR REPLACE FUNCTION public.record_revision_kept() RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF NOT EXISTS (SELECT 1 FROM public.record WHERE id = OLD.record_id) THEN
      RETURN OLD;
    END IF;
  END IF;

  IF TG_OP = 'UPDATE'
    AND OLD.redacted_at IS NULL
    AND NEW.redacted_at IS NOT NULL
    AND current_setting('lumen.revision_redaction', true) = OLD.record_id || ':' || OLD.revision::text
    AND (NEW.record_id, NEW.workspace_id, NEW.revision, NEW.status, NEW.owner_id, NEW.classification, NEW.review_by, NEW.archived,
         NEW.tags, NEW.external_refs, NEW.actor_kind, NEW.actor_account_id, NEW.actor_credential_id, NEW.surface, NEW.reverted_from, NEW.created_at)
      IS NOT DISTINCT FROM
        (OLD.record_id, OLD.workspace_id, OLD.revision, OLD.status, OLD.owner_id, OLD.classification, OLD.review_by, OLD.archived,
         OLD.tags, OLD.external_refs, OLD.actor_kind, OLD.actor_account_id, OLD.actor_credential_id, OLD.surface, OLD.reverted_from, OLD.created_at)
  THEN
    RETURN NEW;
  END IF;

  RAISE EXCEPTION 'revisions cannot be changed, and are deleted only with their record'
    USING ERRCODE = '23001', CONSTRAINT = 'record_revision_kept';
END;
$$;
