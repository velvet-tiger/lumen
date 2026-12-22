-- Partly hand-written. Connections made before migration 0025 have no
-- authorisation code, so no token can act through them (ADR-0019). This
-- revokes any still live, deletes the plugin's tokens of every person and
-- client with no bound connection (such tokens were already refused on
-- /mcp), then adds the CHECK that keeps every live connection bound.
--
-- No audit entries are written for these revocations: the audit log has no
-- actor or surface for a migration (AUDIT_ACTOR_KINDS, AUDIT_SURFACES), as
-- revisions do. Before this migration the table was only ever in
-- development databases.
UPDATE "oauth_connection" SET "revoked_at" = now() WHERE "revoked_at" IS NULL AND "authorization_code_id" IS NULL;--> statement-breakpoint
DELETE FROM "oauth_access_token" AS t WHERE NOT EXISTS (
  SELECT 1 FROM "oauth_connection" AS c
  WHERE c."account_id" = t."user_id" AND c."client_id" = t."client_id" AND c."authorization_code_id" IS NOT NULL
);--> statement-breakpoint
DELETE FROM "oauth_refresh_token" AS t WHERE NOT EXISTS (
  SELECT 1 FROM "oauth_connection" AS c
  WHERE c."account_id" = t."user_id" AND c."client_id" = t."client_id" AND c."authorization_code_id" IS NOT NULL
);--> statement-breakpoint
ALTER TABLE "oauth_connection" ADD CONSTRAINT "oauth_connection_bound_check" CHECK (revoked_at is not null or authorization_code_id is not null);