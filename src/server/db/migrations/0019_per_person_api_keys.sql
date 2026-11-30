ALTER TABLE "workspace_api_key" RENAME TO "api_key";--> statement-breakpoint
ALTER TABLE "api_key" DROP CONSTRAINT "workspace_api_key_workspace_id_workspace_id_fk";--> statement-breakpoint
DROP INDEX "workspace_api_key_workspace_id_idx";--> statement-breakpoint
ALTER INDEX "workspace_api_key_key_idx" RENAME TO "api_key_key_idx";--> statement-breakpoint
ALTER TABLE "api_key" RENAME CONSTRAINT "workspace_api_key_role_check" TO "api_key_role_check";--> statement-breakpoint
ALTER TABLE "api_key" RENAME CONSTRAINT "workspace_api_key_last_four_check" TO "api_key_last_four_check";--> statement-breakpoint
ALTER TABLE "api_key" RENAME COLUMN "workspace_id" TO "account_id";--> statement-breakpoint
ALTER TABLE "api_key" ALTER COLUMN "account_id" DROP NOT NULL;--> statement-breakpoint
UPDATE "api_key" SET "account_id" = NULL;--> statement-breakpoint
ALTER TABLE "api_key" ADD CONSTRAINT "api_key_account_id_user_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "api_key_account_id_idx" ON "api_key" USING btree ("account_id");
