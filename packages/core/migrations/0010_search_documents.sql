-- pg_trgm backs the index for parts of words. It is a trusted extension, so
-- the database owner may enable it without superuser rights.
CREATE EXTENSION IF NOT EXISTS pg_trgm;--> statement-breakpoint
CREATE TABLE "core"."search_documents" (
	"org_id" uuid NOT NULL,
	"source" text NOT NULL,
	"id" text NOT NULL,
	"text" text NOT NULL,
	"tsv" "tsvector" GENERATED ALWAYS AS (to_tsvector('simple'::regconfig, "core"."search_documents"."text")) STORED NOT NULL,
	"attributes" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "search_documents_org_id_source_id_pk" PRIMARY KEY("org_id","source","id")
);
--> statement-breakpoint
ALTER TABLE "core"."search_documents" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "core"."search_documents" ADD CONSTRAINT "search_documents_org_id_organization_org_id_fk" FOREIGN KEY ("org_id") REFERENCES "core"."organization"("org_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "search_documents_tsv_idx" ON "core"."search_documents" USING gin ("tsv");--> statement-breakpoint
CREATE INDEX "search_documents_text_trgm_idx" ON "core"."search_documents" USING gin ("text" gin_trgm_ops);--> statement-breakpoint
CREATE POLICY "search_documents_current" ON "core"."search_documents" AS PERMISSIVE FOR ALL TO public USING ("core"."search_documents"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("core"."search_documents"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);