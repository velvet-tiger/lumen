-- Hand-written: drizzle-kit cannot express a trigger in the schema.
--
-- A workspace with members always has an owner. The service checks this
-- before a change, but the organization plugin writes on its own connection,
-- so two owners demoting or removing each other at once could both pass that
-- check. This deferred constraint trigger runs at commit. It locks the
-- workspace row first, so two such commits are checked one after the other,
-- and the second sees the first. Its error carries the constraint name
-- workspace_member_owner_required, which Lumen maps to the `last_owner`
-- refusal (src/server/db/workspaceConstraints.ts).
--
-- It also means deleting the account of a workspace's only owner fails while
-- the workspace has other members: the cascade would leave them with no owner.
CREATE FUNCTION workspace_member_owner_required() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  affected text;
BEGIN
  FOREACH affected IN ARRAY ARRAY[
    CASE WHEN TG_OP <> 'INSERT' THEN OLD.workspace_id END,
    CASE WHEN TG_OP <> 'DELETE' THEN NEW.workspace_id END
  ] LOOP
    CONTINUE WHEN affected IS NULL;

    PERFORM 1 FROM workspace WHERE id = affected FOR NO KEY UPDATE;

    IF EXISTS (SELECT 1 FROM workspace_member WHERE workspace_id = affected)
      AND NOT EXISTS (SELECT 1 FROM workspace_member WHERE workspace_id = affected AND role = 'owner') THEN
      RAISE EXCEPTION 'a workspace with members must keep an owner'
        USING ERRCODE = '23514', CONSTRAINT = 'workspace_member_owner_required';
    END IF;
  END LOOP;

  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER workspace_member_owner_required
  AFTER INSERT OR UPDATE OR DELETE ON workspace_member
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION workspace_member_owner_required();
