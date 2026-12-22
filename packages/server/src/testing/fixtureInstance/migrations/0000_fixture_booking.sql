CREATE TABLE "fixture_booking" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"label" text NOT NULL,
	"places" integer NOT NULL,
	"record_id" text,
	"summary" text,
	"sources" jsonb NOT NULL,
	CONSTRAINT "fixture_booking_label_unique" UNIQUE("workspace_id","label"),
	CONSTRAINT "fixture_booking_places_check" CHECK ("fixture_booking"."places" > 0)
);
--> statement-breakpoint
ALTER TABLE "fixture_booking" ADD CONSTRAINT "fixture_booking_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fixture_booking" ADD CONSTRAINT "fixture_booking_record_fk" FOREIGN KEY ("record_id","workspace_id") REFERENCES "public"."record"("id","workspace_id") ON DELETE cascade ON UPDATE no action;