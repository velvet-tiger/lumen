CREATE TABLE "contracting_entity" (
	"id" uuid PRIMARY KEY NOT NULL,
	"key" text NOT NULL,
	"name" text NOT NULL,
	"archived_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "contracting_entity_key_check" CHECK (key ~ '^[a-z0-9]+(?:_[a-z0-9]+)*$' and length(key) <= 100),
	CONSTRAINT "contracting_entity_name_check" CHECK (name = btrim(name) and length(name) between 1 and 100)
);
--> statement-breakpoint
CREATE UNIQUE INDEX "contracting_entity_key_unique" ON "contracting_entity" USING btree ("key");--> statement-breakpoint
CREATE UNIQUE INDEX "contracting_entity_name_unique" ON "contracting_entity" USING btree (lower("name"));