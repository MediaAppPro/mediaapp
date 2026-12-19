CREATE TABLE "core"."team" (
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"name" text NOT NULL,
	"name_key" text NOT NULL,
	"description" text,
	"archived_at" timestamp with time zone,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "team_org_id_id_pk" PRIMARY KEY("org_id","id"),
	CONSTRAINT "team_name_length" CHECK (char_length("core"."team"."name") between 1 and 100),
	CONSTRAINT "team_description_length" CHECK ("core"."team"."description" is null or char_length("core"."team"."description") between 1 and 1000)
);
--> statement-breakpoint
ALTER TABLE "core"."team" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "core"."team_member" (
	"org_id" uuid NOT NULL,
	"team_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"is_lead" boolean DEFAULT false NOT NULL,
	"added_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "team_member_org_id_team_id_user_id_pk" PRIMARY KEY("org_id","team_id","user_id")
);
--> statement-breakpoint
ALTER TABLE "core"."team_member" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "core"."team_workspace" (
	"org_id" uuid NOT NULL,
	"team_id" uuid NOT NULL,
	"workspace_id" uuid NOT NULL,
	"role_id" uuid NOT NULL,
	"added_by" uuid,
	"added_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "team_workspace_org_id_team_id_workspace_id_pk" PRIMARY KEY("org_id","team_id","workspace_id")
);
--> statement-breakpoint
ALTER TABLE "core"."team_workspace" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "core"."team" ADD CONSTRAINT "team_org_id_organization_org_id_fk" FOREIGN KEY ("org_id") REFERENCES "core"."organization"("org_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."team" ADD CONSTRAINT "team_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "auth"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."team_member" ADD CONSTRAINT "team_member_org_id_organization_org_id_fk" FOREIGN KEY ("org_id") REFERENCES "core"."organization"("org_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."team_member" ADD CONSTRAINT "team_member_team_fk" FOREIGN KEY ("org_id","team_id") REFERENCES "core"."team"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."team_member" ADD CONSTRAINT "team_member_membership_fk" FOREIGN KEY ("org_id","user_id") REFERENCES "core"."membership"("org_id","user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."team_workspace" ADD CONSTRAINT "team_workspace_org_id_organization_org_id_fk" FOREIGN KEY ("org_id") REFERENCES "core"."organization"("org_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."team_workspace" ADD CONSTRAINT "team_workspace_added_by_user_id_fk" FOREIGN KEY ("added_by") REFERENCES "auth"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."team_workspace" ADD CONSTRAINT "team_workspace_team_fk" FOREIGN KEY ("org_id","team_id") REFERENCES "core"."team"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."team_workspace" ADD CONSTRAINT "team_workspace_workspace_fk" FOREIGN KEY ("org_id","workspace_id") REFERENCES "core"."workspaces"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."team_workspace" ADD CONSTRAINT "team_workspace_role_fk" FOREIGN KEY ("org_id","role_id") REFERENCES "core"."workspace_roles"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "team_name_unique" ON "core"."team" USING btree ("org_id","name_key");--> statement-breakpoint
CREATE INDEX "team_member_user_idx" ON "core"."team_member" USING btree ("org_id","user_id");--> statement-breakpoint
CREATE INDEX "team_workspace_workspace_idx" ON "core"."team_workspace" USING btree ("org_id","workspace_id");--> statement-breakpoint
CREATE POLICY "team_read" ON "core"."team" AS PERMISSIVE FOR SELECT TO public USING ("core"."team"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "team_insert" ON "core"."team" AS PERMISSIVE FOR INSERT TO public WITH CHECK ("core"."team"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid and (select core.sees_all_workspaces()));--> statement-breakpoint
CREATE POLICY "team_update" ON "core"."team" AS PERMISSIVE FOR UPDATE TO public USING ("core"."team"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid and (select core.sees_all_workspaces())) WITH CHECK ("core"."team"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid and (select core.sees_all_workspaces()));--> statement-breakpoint
CREATE POLICY "team_delete" ON "core"."team" AS PERMISSIVE FOR DELETE TO public USING ("core"."team"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid and (select core.sees_all_workspaces()));--> statement-breakpoint
CREATE POLICY "team_member_read" ON "core"."team_member" AS PERMISSIVE FOR SELECT TO public USING ("core"."team_member"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "team_member_insert" ON "core"."team_member" AS PERMISSIVE FOR INSERT TO public WITH CHECK ("core"."team_member"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid and ((select core.sees_all_workspaces()) or ("core"."team_member"."is_lead" = false and core.leads_team("core"."team_member"."team_id"))));--> statement-breakpoint
CREATE POLICY "team_member_update" ON "core"."team_member" AS PERMISSIVE FOR UPDATE TO public USING ("core"."team_member"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid and ((select core.sees_all_workspaces()) or ("core"."team_member"."is_lead" = false and core.leads_team("core"."team_member"."team_id")))) WITH CHECK ("core"."team_member"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid and ((select core.sees_all_workspaces()) or ("core"."team_member"."is_lead" = false and core.leads_team("core"."team_member"."team_id"))));--> statement-breakpoint
CREATE POLICY "team_member_delete" ON "core"."team_member" AS PERMISSIVE FOR DELETE TO public USING ("core"."team_member"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid and ((select core.sees_all_workspaces()) or (core.leads_team("core"."team_member"."team_id") and ("core"."team_member"."is_lead" = false or "core"."team_member"."user_id" = nullif(current_setting('app.user_id', true), '')::uuid))));--> statement-breakpoint
CREATE POLICY "team_workspace_current" ON "core"."team_workspace" AS PERMISSIVE FOR ALL TO public USING ("core"."team_workspace"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid and (current_setting('app.workspace_visibility', true) = 'on' or "core"."team_workspace"."workspace_id" = any ((select core.visible_workspaces())::uuid[]))) WITH CHECK ("core"."team_workspace"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid and (current_setting('app.workspace_visibility', true) = 'on' or "core"."team_workspace"."workspace_id" = any ((select core.visible_workspaces())::uuid[])));