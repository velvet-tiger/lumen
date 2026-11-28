ALTER TABLE "record" DROP CONSTRAINT "record_owner_id_record_id_fk";
--> statement-breakpoint
ALTER TABLE "record" ADD CONSTRAINT "record_owner_id_record_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."record"("id") ON DELETE restrict ON UPDATE no action;