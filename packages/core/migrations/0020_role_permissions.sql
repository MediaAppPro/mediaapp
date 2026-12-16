CREATE TABLE "core"."permission_defaults" (
	"org_id" uuid NOT NULL,
	"permission" text NOT NULL,
	"applied_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "permission_defaults_org_id_permission_pk" PRIMARY KEY("org_id","permission"),
	CONSTRAINT "permission_defaults_permission" CHECK (char_length("core"."permission_defaults"."permission") between 3 and 200)
);
--> statement-breakpoint
ALTER TABLE "core"."permission_defaults" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "core"."workspace_role_permissions" (
	"org_id" uuid NOT NULL,
	"role_id" uuid NOT NULL,
	"permission" text NOT NULL,
	CONSTRAINT "workspace_role_permissions_org_id_role_id_permission_pk" PRIMARY KEY("org_id","role_id","permission"),
	CONSTRAINT "workspace_role_permissions_permission" CHECK (char_length("core"."workspace_role_permissions"."permission") between 3 and 200)
);
--> statement-breakpoint
ALTER TABLE "core"."workspace_role_permissions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "core"."permission_defaults" ADD CONSTRAINT "permission_defaults_org_id_organization_org_id_fk" FOREIGN KEY ("org_id") REFERENCES "core"."organization"("org_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."workspace_role_permissions" ADD CONSTRAINT "workspace_role_permissions_org_id_organization_org_id_fk" FOREIGN KEY ("org_id") REFERENCES "core"."organization"("org_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."workspace_role_permissions" ADD CONSTRAINT "workspace_role_permissions_role_fk" FOREIGN KEY ("org_id","role_id") REFERENCES "core"."workspace_roles"("org_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
DROP POLICY "access_history_current" ON "core"."access_history" CASCADE;--> statement-breakpoint
DROP POLICY "workspace_roles_current" ON "core"."workspace_roles" CASCADE;--> statement-breakpoint
CREATE POLICY "access_history_read" ON "core"."access_history" AS PERMISSIVE FOR SELECT TO public USING ("core"."access_history"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "access_history_insert" ON "core"."access_history" AS PERMISSIVE FOR INSERT TO public WITH CHECK ("core"."access_history"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "organization_permission_defaults" ON "core"."organization" AS PERMISSIVE FOR SELECT TO public USING (current_setting('app.permission_defaults_sweep', true) = 'on');--> statement-breakpoint
CREATE POLICY "workspace_roles_read" ON "core"."workspace_roles" AS PERMISSIVE FOR SELECT TO public USING ("core"."workspace_roles"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "workspace_roles_insert" ON "core"."workspace_roles" AS PERMISSIVE FOR INSERT TO public WITH CHECK ("core"."workspace_roles"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid and (select core.sees_all_workspaces()));--> statement-breakpoint
CREATE POLICY "workspace_roles_update" ON "core"."workspace_roles" AS PERMISSIVE FOR UPDATE TO public USING ("core"."workspace_roles"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid and (select core.sees_all_workspaces())) WITH CHECK ("core"."workspace_roles"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid and (select core.sees_all_workspaces()));--> statement-breakpoint
CREATE POLICY "workspace_roles_delete" ON "core"."workspace_roles" AS PERMISSIVE FOR DELETE TO public USING ("core"."workspace_roles"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid and (select core.sees_all_workspaces()));--> statement-breakpoint
CREATE POLICY "permission_defaults_read" ON "core"."permission_defaults" AS PERMISSIVE FOR SELECT TO public USING ("core"."permission_defaults"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "permission_defaults_insert" ON "core"."permission_defaults" AS PERMISSIVE FOR INSERT TO public WITH CHECK ("core"."permission_defaults"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid and (select core.sees_all_workspaces()));--> statement-breakpoint
CREATE POLICY "permission_defaults_update" ON "core"."permission_defaults" AS PERMISSIVE FOR UPDATE TO public USING ("core"."permission_defaults"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid and (select core.sees_all_workspaces())) WITH CHECK ("core"."permission_defaults"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid and (select core.sees_all_workspaces()));--> statement-breakpoint
CREATE POLICY "permission_defaults_delete" ON "core"."permission_defaults" AS PERMISSIVE FOR DELETE TO public USING ("core"."permission_defaults"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid and (select core.sees_all_workspaces()));--> statement-breakpoint
CREATE POLICY "permission_defaults_sweep" ON "core"."permission_defaults" AS PERMISSIVE FOR SELECT TO public USING (current_setting('app.permission_defaults_sweep', true) = 'on');--> statement-breakpoint
CREATE POLICY "workspace_role_permissions_read" ON "core"."workspace_role_permissions" AS PERMISSIVE FOR SELECT TO public USING ("core"."workspace_role_permissions"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "workspace_role_permissions_insert" ON "core"."workspace_role_permissions" AS PERMISSIVE FOR INSERT TO public WITH CHECK ("core"."workspace_role_permissions"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid and (select core.sees_all_workspaces()));--> statement-breakpoint
CREATE POLICY "workspace_role_permissions_update" ON "core"."workspace_role_permissions" AS PERMISSIVE FOR UPDATE TO public USING ("core"."workspace_role_permissions"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid and (select core.sees_all_workspaces())) WITH CHECK ("core"."workspace_role_permissions"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid and (select core.sees_all_workspaces()));--> statement-breakpoint
CREATE POLICY "workspace_role_permissions_delete" ON "core"."workspace_role_permissions" AS PERMISSIVE FOR DELETE TO public USING ("core"."workspace_role_permissions"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid and (select core.sees_all_workspaces()));