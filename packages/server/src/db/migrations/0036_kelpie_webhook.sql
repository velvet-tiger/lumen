CREATE TABLE "kelpie_webhook_delivery" (
	"workspace_id" text NOT NULL,
	"delivery_id" text NOT NULL,
	"received_at" timestamp with time zone NOT NULL,
	CONSTRAINT "kelpie_webhook_delivery_pkey" PRIMARY KEY("workspace_id","delivery_id"),
	CONSTRAINT "kelpie_webhook_delivery_id_check" CHECK (length("kelpie_webhook_delivery"."delivery_id") between 1 and 200)
);
--> statement-breakpoint
ALTER TABLE "kelpie_connection" ADD COLUMN "kelpie_webhook_id" text;--> statement-breakpoint
ALTER TABLE "kelpie_connection" ADD COLUMN "sealed_webhook_secret" text;--> statement-breakpoint
ALTER TABLE "kelpie_connection" ADD COLUMN "webhook_status" text DEFAULT 'none' NOT NULL;--> statement-breakpoint
ALTER TABLE "kelpie_connection" ADD COLUMN "webhook_last_failure" text;--> statement-breakpoint
ALTER TABLE "kelpie_webhook_delivery" ADD CONSTRAINT "kelpie_webhook_delivery_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "kelpie_webhook_delivery_received_at_idx" ON "kelpie_webhook_delivery" USING btree ("received_at");--> statement-breakpoint
ALTER TABLE "kelpie_connection" ADD CONSTRAINT "kelpie_connection_webhook_status_check" CHECK (webhook_status in ('registered', 'failing', 'none'));--> statement-breakpoint
ALTER TABLE "kelpie_connection" ADD CONSTRAINT "kelpie_connection_webhook_secret_check" CHECK (("kelpie_connection"."webhook_status" = 'registered') = ("kelpie_connection"."sealed_webhook_secret" is not null));--> statement-breakpoint
ALTER TABLE "kelpie_connection" ADD CONSTRAINT "kelpie_connection_webhook_id_check" CHECK (("kelpie_connection"."webhook_status" = 'registered') = ("kelpie_connection"."kelpie_webhook_id" is not null));--> statement-breakpoint
ALTER TABLE "kelpie_connection" ADD CONSTRAINT "kelpie_connection_webhook_failure_check" CHECK (("kelpie_connection"."webhook_status" = 'failing') = ("kelpie_connection"."webhook_last_failure" is not null));--> statement-breakpoint
ALTER TABLE "kelpie_connection" ADD CONSTRAINT "kelpie_connection_webhook_connected_check" CHECK ("kelpie_connection"."status" <> 'disconnected' or "kelpie_connection"."webhook_status" = 'none');