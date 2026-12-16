-- A workspace-level table: workspace_id and the agreed form in its policy.
CREATE TABLE "card" (
	"id" serial PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL REFERENCES "core"."organization" ("org_id"),
	"workspace_id" uuid NOT NULL,
	"title" text NOT NULL
);
--> statement-breakpoint
ALTER TABLE "card" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "card" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "card_current" ON "card"
	USING ("org_id" = nullif(current_setting('app.org_id', true), '')::uuid
		AND "workspace_id" = any ((select core.visible_workspaces())::uuid[]))
	WITH CHECK ("org_id" = nullif(current_setting('app.org_id', true), '')::uuid
		AND "workspace_id" = any ((select core.visible_workspaces())::uuid[]));
