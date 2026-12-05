CREATE TABLE "notes"."note" (
	"id" serial PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL REFERENCES "core"."organization" ("org_id"),
	"text" text NOT NULL
);
--> statement-breakpoint
ALTER TABLE "notes"."note" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "notes"."note" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "note_current" ON "notes"."note"
	USING ("org_id" = nullif(current_setting('app.org_id', true), '')::uuid)
	WITH CHECK ("org_id" = nullif(current_setting('app.org_id', true), '')::uuid);
