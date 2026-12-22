ALTER TABLE "workspace_invitation" DROP CONSTRAINT "workspace_invitation_inviter_id_user_id_fk";
--> statement-breakpoint
ALTER TABLE "workspace_invitation" ALTER COLUMN "inviter_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "invitation" ADD COLUMN "revoked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "workspace_invitation" ADD CONSTRAINT "workspace_invitation_inviter_id_user_id_fk" FOREIGN KEY ("inviter_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "workspace_invitation_pending_unique" ON "workspace_invitation" USING btree ("workspace_id","email") WHERE status = 'pending';--> statement-breakpoint
ALTER TABLE "workspace" ADD CONSTRAINT "workspace_slug_check" CHECK (slug ~ '^[a-z0-9]+(?:-[a-z0-9]+)*$');