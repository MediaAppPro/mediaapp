-- Every item gets a home workspace (#105, sections 4 and 6). The column is
-- added, every existing item gets workspace 0 of its organization, and only
-- then is it made `not null`, in this one migration; restricted mode (#107)
-- moves no rows. The organizations are read with Row-Level Security relaxed
-- for the owner, inside this migration's transaction only, and each
-- organization's items are written with it set, acting for the whole
-- organization, so the policies check every row, as in the workspaces
-- migration.
ALTER TABLE "core"."items" ADD COLUMN "workspace_id" uuid;--> statement-breakpoint
ALTER TABLE "core"."organization" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
DO $$
DECLARE
  org uuid;
BEGIN
  FOR org IN SELECT "org_id" FROM "core"."organization" LOOP
    PERFORM set_config('app.org_id', org::text, true);
    PERFORM set_config('app.whole_org', 'on', true);
    UPDATE "core"."items" i
    SET "workspace_id" = w."id"
    FROM "core"."workspaces" w
    WHERE i."org_id" = org AND w."org_id" = org AND w."number" = 0;
  END LOOP;
  PERFORM set_config('app.org_id', '', true);
  PERFORM set_config('app.whole_org', '', true);
END
$$;--> statement-breakpoint
ALTER TABLE "core"."organization" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "core"."items" ALTER COLUMN "workspace_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "core"."items" ADD CONSTRAINT "items_workspace_fk" FOREIGN KEY ("org_id","workspace_id") REFERENCES "core"."workspaces"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "items_workspace_idx" ON "core"."items" USING btree ("org_id","workspace_id","updated_at");--> statement-breakpoint
ALTER POLICY "item_history_current" ON "core"."item_history" TO public USING ("core"."item_history"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid and core.item_visible("core"."item_history"."item_id", null::uuid, (select core.item_scope()))) WITH CHECK ("core"."item_history"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
ALTER POLICY "items_current" ON "core"."items" TO public USING ("core"."items"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid and core.item_visible("core"."items"."id", "core"."items"."workspace_id", (select core.item_scope()))) WITH CHECK ("core"."items"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);
