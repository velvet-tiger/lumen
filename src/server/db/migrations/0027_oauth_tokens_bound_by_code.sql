-- Hand-written: a data fix, with no schema change.
--
-- Migration 0026 deleted tokens by person and client, so a revoked
-- connection's tokens survived when the same person and client also had a
-- bound connection. Such a leftover refresh token, used again, could make
-- the plugin end every refresh-linked token of that person and client
-- (ADR-0019, Risks). This deletes every access token, then every refresh
-- token, that no live connection's code issued. /mcp already refused them.
-- Safe to run again: a second run finds nothing.
DELETE FROM "oauth_access_token" AS t
WHERE t."authorization_code_id" IS NULL
   OR NOT EXISTS (
     SELECT 1 FROM "oauth_connection" AS c
     WHERE c."authorization_code_id" = t."authorization_code_id" AND c."revoked_at" IS NULL
   );--> statement-breakpoint
DELETE FROM "oauth_refresh_token" AS t
WHERE t."authorization_code_id" IS NULL
   OR NOT EXISTS (
     SELECT 1 FROM "oauth_connection" AS c
     WHERE c."authorization_code_id" = t."authorization_code_id" AND c."revoked_at" IS NULL
   );
