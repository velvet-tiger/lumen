-- Hand-written: drizzle-kit cannot express a trigger in the schema.
--
-- The audit log is append-only in the database, not only in the app. These
-- triggers refuse every UPDATE and TRUNCATE of audit_entry, and every DELETE
-- of an entry younger than 7 years, whoever runs it. A later clean-up job can
-- delete entries older than that without changing this trigger. The error
-- carries SQLSTATE 23001 (restrict_violation) and the constraint name
-- audit_entry_append_only, so tests and logs can tell it apart.
--
-- The database owner can still drop the trigger. Stopping that needs the app
-- to connect as a role that does not own the table, which is a hosting
-- decision (LIT-5).
CREATE FUNCTION audit_entry_append_only() RETURNS trigger
LANGUAGE plpgsql AS $$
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
CREATE TRIGGER audit_entry_no_update
  BEFORE UPDATE ON audit_entry
  FOR EACH ROW EXECUTE FUNCTION audit_entry_append_only();
--> statement-breakpoint
CREATE TRIGGER audit_entry_no_early_delete
  BEFORE DELETE ON audit_entry
  FOR EACH ROW EXECUTE FUNCTION audit_entry_append_only();
--> statement-breakpoint
CREATE TRIGGER audit_entry_no_truncate
  BEFORE TRUNCATE ON audit_entry
  FOR EACH STATEMENT EXECUTE FUNCTION audit_entry_append_only();
--> statement-breakpoint
-- Better Auth creates an account when an invited address first signs in, and
-- runs its own "after" hook only once that commits. Recording it here puts the
-- entry in the same transaction as the account row. The action name must
-- match src/server/audit/events.ts.
CREATE FUNCTION audit_account_created() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO audit_entry (action, actor_kind, actor_account_id, actor_email, surface, target_type, target_id)
  VALUES ('auth.account_created', 'account', NEW.id, NEW.email, 'ui', 'account', NEW.id);

  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER audit_account_created
  AFTER INSERT ON "user"
  FOR EACH ROW EXECUTE FUNCTION audit_account_created();
--> statement-breakpoint
-- Better Auth 1.7.28 writes the session of a sign-in outside any transaction
-- (oauth2/link-account.mjs). A session row exists only once the sign-in gate
-- has let the sign-in through, so its insert is the sign-in. Recording it here
-- makes the entry part of the same statement. The action name must match
-- src/server/audit/events.ts.
CREATE FUNCTION audit_signed_in() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO audit_entry (action, actor_kind, actor_account_id, actor_email, surface, target_type, target_id, details, ip_address)
  VALUES (
    'auth.signed_in',
    'account',
    NEW.user_id,
    (SELECT email FROM "user" WHERE id = NEW.user_id),
    'ui',
    'session',
    NEW.id,
    jsonb_build_object('userAgent', NEW.user_agent),
    NEW.ip_address
  );

  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER audit_signed_in
  AFTER INSERT ON session
  FOR EACH ROW EXECUTE FUNCTION audit_signed_in();
