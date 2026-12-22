DROP INDEX "oauth_connection_live_idx";--> statement-breakpoint
ALTER TABLE "oauth_connection" ADD COLUMN "authorization_code_id" text;--> statement-breakpoint
CREATE INDEX "oauth_connection_account_client_idx" ON "oauth_connection" USING btree ("account_id","client_id");--> statement-breakpoint
CREATE UNIQUE INDEX "oauth_connection_authorization_code_id_idx" ON "oauth_connection" USING btree ("authorization_code_id");