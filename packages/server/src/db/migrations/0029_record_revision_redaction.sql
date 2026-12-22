ALTER TABLE "record_revision" ADD COLUMN "redacted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "record_revision" ADD COLUMN "redacted_by_account_id" text;--> statement-breakpoint
ALTER TABLE "record_revision" ADD CONSTRAINT "record_revision_redacted_check" CHECK ((redacted_at is null) = (redacted_by_account_id is null));--> statement-breakpoint
-- Hand-written from here: drizzle-kit cannot express a trigger or a function.
--
-- Removes the content of one revision (ADR-0021, VEL-578). Revisions are still
-- kept as written, except for this one change. The trigger refuses every
-- UPDATE that is not the one redact_record_revision() makes, as migration 0016
-- left it, and refuses any change to a column other than the content and the
-- redaction columns.
--
-- The one allowed UPDATE needs two things: the transaction has set
-- lumen.revision_redaction to this revision's key (record id, a colon, the
-- revision number), and the revision has not been redacted before. The key
-- is unambiguous because a revision number holds no colon. The setting is
-- local to the transaction, so it ends with it.
--
-- The function, not the app, decides what a redacted revision holds.
-- Redacting clears the title, slug, body, fields, summary and sources, and
-- keeps everything else. Tags are kept as well: they are names of the
-- workspace's own areas, not content (ADR-0021, decision D1).
--
-- This is a guard against mistakes by Lumen's own code, not against someone
-- holding the app's credentials. Until VEL-511 gives the app a role that does
-- not own the table, the app connects as the owner, and the owner can set the
-- setting and update the row. SECURITY DEFINER runs the function as its owner,
-- so it stops the app's role only once the owner and the app are separate
-- roles. The fixed search path stops a temporary table from standing in.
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
         NEW.tags, NEW.actor_kind, NEW.actor_account_id, NEW.actor_credential_id, NEW.surface, NEW.reverted_from, NEW.created_at)
      IS NOT DISTINCT FROM
        (OLD.record_id, OLD.workspace_id, OLD.revision, OLD.status, OLD.owner_id, OLD.classification, OLD.review_by, OLD.archived,
         OLD.tags, OLD.actor_kind, OLD.actor_account_id, OLD.actor_credential_id, OLD.surface, OLD.reverted_from, OLD.created_at)
  THEN
    RETURN NEW;
  END IF;

  RAISE EXCEPTION 'revisions cannot be changed, and are deleted only with their record'
    USING ERRCODE = '23001', CONSTRAINT = 'record_revision_kept';
END;
$$;
--> statement-breakpoint
CREATE FUNCTION public.redact_record_revision(
  p_record_id text,
  p_workspace_id text,
  p_revision integer,
  p_account_id text,
  p_at timestamp with time zone
) RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  PERFORM set_config('lumen.revision_redaction', p_record_id || ':' || p_revision::text, true);

  UPDATE public.record_revision
  SET title = 'Removed',
      slug = 'removed',
      body = '',
      fields = '{}'::jsonb,
      summary = NULL,
      sources = '[]'::jsonb,
      redacted_at = p_at,
      redacted_by_account_id = p_account_id
  WHERE record_id = p_record_id AND workspace_id = p_workspace_id AND revision = p_revision;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'revision % of record % is not in workspace %', p_revision, p_record_id, p_workspace_id
      USING ERRCODE = 'P0002', CONSTRAINT = 'record_revision_redaction_target';
  END IF;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.redact_record_revision(text, text, integer, text, timestamp with time zone) FROM PUBLIC;