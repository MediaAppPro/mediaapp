-- A table that points at items, and two views, one of them published.
CREATE TABLE "card" (
	"id" serial PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL REFERENCES "core"."organization" ("org_id"),
	"item_id" uuid NOT NULL,
	"status" text NOT NULL
);
--> statement-breakpoint
ALTER TABLE "card" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "card" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "card_current" ON "card"
	USING ("org_id" = nullif(current_setting('app.org_id', true), '')::uuid)
	WITH CHECK ("org_id" = nullif(current_setting('app.org_id', true), '')::uuid);
--> statement-breakpoint
CREATE VIEW "card_status" WITH (security_invoker = true) AS
	SELECT "org_id", "item_id", "status" FROM "card";
--> statement-breakpoint
CREATE VIEW "card_draft" WITH (security_invoker = true) AS
	SELECT "org_id", "item_id" FROM "card" WHERE "status" = 'draft';
