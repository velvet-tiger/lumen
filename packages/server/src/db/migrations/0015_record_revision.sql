CREATE TABLE "record_revision" (
	"record_id" text NOT NULL,
	"workspace_id" text NOT NULL,
	"revision" integer NOT NULL,
	"title" text NOT NULL,
	"slug" text NOT NULL,
	"status" text NOT NULL,
	"owner_id" text,
	"body" text NOT NULL,
	"fields" jsonb NOT NULL,
	"classification" text,
	"review_by" date,
	"archived" boolean NOT NULL,
	"tags" jsonb NOT NULL,
	"actor_kind" text NOT NULL,
	"actor_account_id" text,
	"actor_credential_id" text,
	"surface" text NOT NULL,
	"summary" text,
	"sources" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"reverted_from" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "record_revision_pkey" PRIMARY KEY("record_id","revision"),
	CONSTRAINT "record_revision_revision_check" CHECK (revision >= 1),
	CONSTRAINT "record_revision_actor_kind_check" CHECK (actor_kind in ('account', 'api_key', 'oauth_client', 'operator', 'system')),
	CONSTRAINT "record_revision_surface_check" CHECK (surface in ('ui', 'api', 'mcp', 'cli', 'migration')),
	CONSTRAINT "record_revision_summary_check" CHECK (summary is null or length(summary) between 1 and 500),
	CONSTRAINT "record_revision_sources_check" CHECK (jsonb_typeof(sources) = 'array'),
	CONSTRAINT "record_revision_tags_check" CHECK (jsonb_typeof(tags) = 'array'),
	CONSTRAINT "record_revision_fields_check" CHECK (jsonb_typeof(fields) = 'object'),
	CONSTRAINT "record_revision_reverted_from_check" CHECK (reverted_from is null or (reverted_from >= 1 and reverted_from < revision))
);
--> statement-breakpoint
ALTER TABLE "record_revision" ADD CONSTRAINT "record_revision_record_fk" FOREIGN KEY ("record_id","workspace_id") REFERENCES "public"."record"("id","workspace_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
-- Hand-written from here: drizzle-kit cannot express a trigger or a data step.
--
-- Revisions are kept as written (ADR-0013). This trigger refuses every UPDATE,
-- and every DELETE except the one the record key's cascade makes when the
-- record itself is deleted: by the time the cascade deletes a revision, its
-- record row is gone, so the check below finds none. A DELETE made while the
-- record still exists is refused. The error carries SQLSTATE 23001
-- (restrict_violation) and the constraint name record_revision_kept, like the
-- audit log's (migration 0005).
--
-- TRUNCATE is refused too. As with the audit log, the database owner can still
-- drop the trigger; stopping that is a hosting decision (LIT-5).
CREATE FUNCTION record_revision_kept() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF NOT EXISTS (SELECT 1 FROM record WHERE id = OLD.record_id) THEN
      RETURN OLD;
    END IF;
  END IF;

  RAISE EXCEPTION 'revisions cannot be changed, and are deleted only with their record'
    USING ERRCODE = '23001', CONSTRAINT = 'record_revision_kept';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER record_revision_no_update
  BEFORE UPDATE ON record_revision
  FOR EACH ROW EXECUTE FUNCTION record_revision_kept();
--> statement-breakpoint
CREATE TRIGGER record_revision_no_delete
  BEFORE DELETE ON record_revision
  FOR EACH ROW EXECUTE FUNCTION record_revision_kept();
--> statement-breakpoint
CREATE TRIGGER record_revision_no_truncate
  BEFORE TRUNCATE ON record_revision
  FOR EACH STATEMENT EXECUTE FUNCTION record_revision_kept();
--> statement-breakpoint
-- Every record that exists now gets one revision, at its current number, as it
-- is now. Earlier revisions were never kept, so the summary says so. The tags
-- are the record's tags now, with their names now, ordered as records show them.
INSERT INTO record_revision (
  record_id, workspace_id, revision, title, slug, status, owner_id, body, fields, classification, review_by, archived, tags,
  actor_kind, surface, summary, created_at
)
SELECT
  r.id, r.workspace_id, r.revision, r.title, r.slug, r.status, r.owner_id, r.body, r.fields, r.classification, r.review_by,
  r.archived_at IS NOT NULL,
  COALESCE(
    (
      SELECT jsonb_agg(jsonb_build_object('id', t.id, 'name', t.name) ORDER BY lower(t.name), t.id)
      FROM record_tag rt
      JOIN tag t ON t.id = rt.tag_id AND t.workspace_id = rt.workspace_id
      WHERE rt.record_id = r.id
    ),
    '[]'::jsonb
  ),
  'system', 'migration', 'History before revisions were kept is not available', r.updated_at
FROM record r;
