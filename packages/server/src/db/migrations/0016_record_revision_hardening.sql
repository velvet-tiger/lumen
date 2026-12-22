-- Hand-written: drizzle-kit cannot express a trigger in the schema.
--
-- Hardens the revision trigger from migration 0015, as 0006 did for the audit
-- triggers. That migration is applied, so it is not edited.
--
-- The function now runs with a fixed search_path and names its table in full.
-- Before, it read `record` from the caller's path, which puts pg_temp first:
-- a session that made a temporary table called `record` could make the check
-- find no record, and delete a revision while its record still exists.
-- pg_temp is named last, so nothing in it is found before public.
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

  RAISE EXCEPTION 'revisions cannot be changed, and are deleted only with their record'
    USING ERRCODE = '23001', CONSTRAINT = 'record_revision_kept';
END;
$$;
