-- Hand-written: drizzle-kit cannot express a trigger in the schema.
--
-- Hardens the audit triggers from migration 0005. That migration is applied,
-- so it is not edited.
--
-- 1. The database sets occurred_at on every insert, whatever the caller
--    supplied. Otherwise anyone holding the app's credentials could insert an
--    entry dated 8 years ago and then delete it under the 7-year rule.
--    clock_timestamp() rather than now(): entries written in one transaction
--    then keep the order they were written in.
-- 2. Every trigger function runs with a fixed search_path and names its
--    tables in full, so a table of the same name earlier on a caller's path
--    cannot stand in for audit_entry, "user" or session.
-- 3. The session trigger keeps at most 512 characters of the user agent. It
--    is a header the client chooses.
--
-- The IP the session trigger copies comes from a header the client chooses
-- too, until LIT-5 sets Better Auth's ipAddressHeaders and trustedProxies.
-- The API names it clientReportedIp for that reason.
CREATE FUNCTION public.audit_entry_set_occurred_at() RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  NEW.occurred_at := clock_timestamp();

  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER audit_entry_set_occurred_at
  BEFORE INSERT ON public.audit_entry
  FOR EACH ROW EXECUTE FUNCTION public.audit_entry_set_occurred_at();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.audit_entry_append_only() RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.occurred_at <= now() - interval '7 years' THEN
      RETURN OLD;
    END IF;
  END IF;

  RAISE EXCEPTION 'audit entries cannot be changed, and cannot be deleted until they are 7 years old'
    USING ERRCODE = '23001', CONSTRAINT = 'audit_entry_append_only';
END;
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.audit_account_created() RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  INSERT INTO public.audit_entry (action, actor_kind, actor_account_id, actor_email, surface, target_type, target_id)
  VALUES ('auth.account_created', 'account', NEW.id, NEW.email, 'ui', 'account', NEW.id);

  RETURN NULL;
END;
$$;
--> statement-breakpoint
-- NEW.ip_address is what Better Auth read from the request headers. Until
-- LIT-5 sets ipAddressHeaders and trustedProxies, the client chooses it.
CREATE OR REPLACE FUNCTION public.audit_signed_in() RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  INSERT INTO public.audit_entry (action, actor_kind, actor_account_id, actor_email, surface, target_type, target_id, details, ip_address)
  VALUES (
    'auth.signed_in',
    'account',
    NEW.user_id,
    (SELECT email FROM public."user" WHERE id = NEW.user_id),
    'ui',
    'session',
    NEW.id,
    jsonb_build_object('userAgent', left(NEW.user_agent, 512)),
    NEW.ip_address
  );

  RETURN NULL;
END;
$$;
