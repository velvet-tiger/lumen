CREATE TABLE "audit_entry" (
	"id" text PRIMARY KEY DEFAULT gen_random_uuid()::text NOT NULL,
	"occurred_at" timestamp with time zone DEFAULT now() NOT NULL,
	"action" text NOT NULL,
	"actor_kind" text NOT NULL,
	"actor_account_id" text,
	"actor_credential_id" text,
	"actor_email" text,
	"surface" text NOT NULL,
	"workspace_id" text,
	"target_type" text,
	"target_id" text,
	"details" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"ip_address" text,
	CONSTRAINT "audit_entry_actor_kind_check" CHECK (actor_kind in ('account', 'api_key', 'oauth_client', 'operator', 'anonymous')),
	CONSTRAINT "audit_entry_surface_check" CHECK (surface in ('ui', 'api', 'mcp', 'cli'))
);
--> statement-breakpoint
CREATE INDEX "audit_entry_occurred_at_idx" ON "audit_entry" USING btree ("occurred_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "audit_entry_workspace_id_occurred_at_idx" ON "audit_entry" USING btree ("workspace_id","occurred_at" DESC NULLS LAST);