-- Hand-written: drizzle-kit cannot express a trigger in the schema.
--
-- Hardens the owner trigger from migration 0003, as 0016 did for revisions.
-- That migration is applied, so it is not edited.
--
-- The function now runs with a fixed search_path and names its tables in
-- full. Before, it read `workspace` and `workspace_member` from the caller's
-- path, which puts pg_temp first: a session with a temporary table called
-- `workspace_member` holding an owner row could let a workspace lose its last
-- owner. pg_temp is named last, so nothing in it is found before public.
CREATE OR REPLACE FUNCTION public.workspace_member_owner_required() RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  affected text;
BEGIN
  FOREACH affected IN ARRAY ARRAY[
    CASE WHEN TG_OP <> 'INSERT' THEN OLD.workspace_id END,
    CASE WHEN TG_OP <> 'DELETE' THEN NEW.workspace_id END
  ] LOOP
    CONTINUE WHEN affected IS NULL;

    PERFORM 1 FROM public.workspace WHERE id = affected FOR NO KEY UPDATE;

    IF EXISTS (SELECT 1 FROM public.workspace_member WHERE workspace_id = affected)
      AND NOT EXISTS (SELECT 1 FROM public.workspace_member WHERE workspace_id = affected AND role = 'owner') THEN
      RAISE EXCEPTION 'a workspace with members must keep an owner'
        USING ERRCODE = '23514', CONSTRAINT = 'workspace_member_owner_required';
    END IF;
  END LOOP;

  RETURN NULL;
END;
$$;
--> statement-breakpoint
-- The audit functions (0006) already name every table in full, so a
-- temporary table cannot stand in for one. Their search_path left pg_temp
-- off, which Postgres then searches first; it is named last here too, so a
-- later edit that drops a schema name stays safe.
ALTER FUNCTION public.audit_entry_set_occurred_at() SET search_path = public, pg_temp;
--> statement-breakpoint
ALTER FUNCTION public.audit_entry_append_only() SET search_path = public, pg_temp;
--> statement-breakpoint
ALTER FUNCTION public.audit_account_created() SET search_path = public, pg_temp;
--> statement-breakpoint
ALTER FUNCTION public.audit_signed_in() SET search_path = public, pg_temp;
