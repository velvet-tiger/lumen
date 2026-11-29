-- Hand-written: drizzle-kit cannot express an expression index on a SQL
-- function, nor a collation inside an index expression.
--
-- Indexes for the vendor dates the needs-attention view (LIT-33) will read
-- (LIT-28, ADR-0010). A vendor's next due-diligence review is the record's
-- review date, which `record_review_by_idx` already covers (decision 43).
--
-- Dates in `fields` are stored as YYYY-MM-DD text. Compared with the "C"
-- collation, byte by byte, they sort as dates whatever the database's
-- collation. A query reads them with the same expression to use the index.
CREATE INDEX "record_vendor_renewal_date_idx" ON "record" USING btree ((("fields" ->> 'renewalDate') COLLATE "C")) WHERE "type" = 'vendor';
--> statement-breakpoint
-- The earliest expiry date among a vendor's certifications, or null when it
-- lists none with a date. Immutable: it reads only its argument, so it can be
-- indexed. Anything that is not an array of objects counts as no
-- certifications, so a malformed value never makes an insert fail here: the
-- type's schema refuses it first.
CREATE FUNCTION public.vendor_earliest_certification_expiry(fields jsonb) RETURNS text
LANGUAGE sql
IMMUTABLE
STRICT
PARALLEL SAFE
SET search_path = pg_catalog
AS $$
  SELECT min((certification ->> 'expiresOn') COLLATE "C")
  FROM jsonb_array_elements(
    CASE WHEN jsonb_typeof(fields -> 'certifications') = 'array' THEN fields -> 'certifications' ELSE '[]'::jsonb END
  ) AS certification
  WHERE jsonb_typeof(certification) = 'object'
$$;
--> statement-breakpoint
CREATE INDEX "record_vendor_certification_expiry_idx" ON "record" USING btree ((public.vendor_earliest_certification_expiry("fields") COLLATE "C")) WHERE "type" = 'vendor';
