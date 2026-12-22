ALTER TABLE "oauth_connection" DROP CONSTRAINT "oauth_connection_client_id_oauth_client_client_id_fk";
--> statement-breakpoint
ALTER TABLE "oauth_connection" ADD CONSTRAINT "oauth_connection_client_id_oauth_client_client_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."oauth_client"("client_id") ON DELETE no action ON UPDATE no action;