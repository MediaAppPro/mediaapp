ALTER TABLE "core"."items" ADD COLUMN "description" text;--> statement-breakpoint
ALTER TABLE "core"."search_documents" ADD COLUMN "detail" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "core"."search_documents" ADD COLUMN "detail_tsv" "tsvector" GENERATED ALWAYS AS (to_tsvector('simple'::regconfig, "core"."search_documents"."detail")) STORED NOT NULL;--> statement-breakpoint
CREATE INDEX "search_documents_detail_tsv_idx" ON "core"."search_documents" USING gin ("detail_tsv");--> statement-breakpoint
CREATE INDEX "search_documents_detail_trgm_idx" ON "core"."search_documents" USING gin ("detail" gin_trgm_ops);--> statement-breakpoint
ALTER TABLE "core"."items" ADD CONSTRAINT "items_description_length" CHECK ("core"."items"."description" is null or char_length("core"."items"."description") between 1 and 500);