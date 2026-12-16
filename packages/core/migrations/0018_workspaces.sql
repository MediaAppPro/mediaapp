CREATE TABLE "core"."access_history" (
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	"actor_id" uuid,
	"subject_type" text NOT NULL,
	"subject_id" uuid NOT NULL,
	"change" jsonb NOT NULL,
	CONSTRAINT "access_history_org_id_id_pk" PRIMARY KEY("org_id","id"),
	CONSTRAINT "access_history_subject_type" CHECK ("core"."access_history"."subject_type" in ('workspace', 'workspace_role', 'team'))
);
--> statement-breakpoint
ALTER TABLE "core"."access_history" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "core"."workspace_members" (
	"org_id" uuid NOT NULL,
	"workspace_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"role_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "workspace_members_org_id_workspace_id_user_id_pk" PRIMARY KEY("org_id","workspace_id","user_id")
);
--> statement-breakpoint
ALTER TABLE "core"."workspace_members" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "core"."workspace_roles" (
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"key" text,
	"name" text,
	"name_key" text,
	"position" integer DEFAULT 0 NOT NULL,
	"archived_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "workspace_roles_org_id_id_pk" PRIMARY KEY("org_id","id"),
	CONSTRAINT "workspace_roles_key_or_name" CHECK ("core"."workspace_roles"."key" is not null or "core"."workspace_roles"."name" is not null),
	CONSTRAINT "workspace_roles_name_length" CHECK ("core"."workspace_roles"."name" is null or char_length("core"."workspace_roles"."name") between 1 and 100),
	CONSTRAINT "workspace_roles_name_key" CHECK (("core"."workspace_roles"."name" is null) = ("core"."workspace_roles"."name_key" is null))
);
--> statement-breakpoint
ALTER TABLE "core"."workspace_roles" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "core"."workspaces" (
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"key" text,
	"name" text,
	"name_key" text,
	"position" integer DEFAULT 0 NOT NULL,
	"archived_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"number" integer NOT NULL,
	CONSTRAINT "workspaces_org_id_id_pk" PRIMARY KEY("org_id","id"),
	CONSTRAINT "workspaces_key_or_name" CHECK ("core"."workspaces"."key" is not null or "core"."workspaces"."name" is not null),
	CONSTRAINT "workspaces_name_length" CHECK ("core"."workspaces"."name" is null or char_length("core"."workspaces"."name") between 1 and 100),
	CONSTRAINT "workspaces_name_key" CHECK (("core"."workspaces"."name" is null) = ("core"."workspaces"."name_key" is null)),
	CONSTRAINT "workspaces_number" CHECK ("core"."workspaces"."number" >= 0),
	CONSTRAINT "workspaces_main_open" CHECK ("core"."workspaces"."number" <> 0 or "core"."workspaces"."archived_at" is null)
);
--> statement-breakpoint
ALTER TABLE "core"."workspaces" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "core"."organization" ADD COLUMN "next_workspace_number" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "core"."access_history" ADD CONSTRAINT "access_history_org_id_organization_org_id_fk" FOREIGN KEY ("org_id") REFERENCES "core"."organization"("org_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."access_history" ADD CONSTRAINT "access_history_actor_id_user_id_fk" FOREIGN KEY ("actor_id") REFERENCES "auth"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."workspace_members" ADD CONSTRAINT "workspace_members_org_id_organization_org_id_fk" FOREIGN KEY ("org_id") REFERENCES "core"."organization"("org_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."workspace_members" ADD CONSTRAINT "workspace_members_workspace_fk" FOREIGN KEY ("org_id","workspace_id") REFERENCES "core"."workspaces"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."workspace_members" ADD CONSTRAINT "workspace_members_membership_fk" FOREIGN KEY ("org_id","user_id") REFERENCES "core"."membership"("org_id","user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."workspace_members" ADD CONSTRAINT "workspace_members_role_fk" FOREIGN KEY ("org_id","role_id") REFERENCES "core"."workspace_roles"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."workspace_roles" ADD CONSTRAINT "workspace_roles_org_id_organization_org_id_fk" FOREIGN KEY ("org_id") REFERENCES "core"."organization"("org_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."workspaces" ADD CONSTRAINT "workspaces_org_id_organization_org_id_fk" FOREIGN KEY ("org_id") REFERENCES "core"."organization"("org_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "access_history_subject_idx" ON "core"."access_history" USING btree ("org_id","subject_type","subject_id","at");--> statement-breakpoint
CREATE INDEX "access_history_at_idx" ON "core"."access_history" USING btree ("org_id","at");--> statement-breakpoint
CREATE INDEX "workspace_members_user_idx" ON "core"."workspace_members" USING btree ("org_id","user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "workspace_roles_key_unique" ON "core"."workspace_roles" USING btree ("org_id","key") WHERE "core"."workspace_roles"."key" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "workspace_roles_name_unique" ON "core"."workspace_roles" USING btree ("org_id","name_key") WHERE "core"."workspace_roles"."name_key" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "workspaces_key_unique" ON "core"."workspaces" USING btree ("org_id","key") WHERE "core"."workspaces"."key" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "workspaces_name_unique" ON "core"."workspaces" USING btree ("org_id","name_key") WHERE "core"."workspaces"."name_key" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "workspaces_number_unique" ON "core"."workspaces" USING btree ("org_id","number");--> statement-breakpoint
ALTER TABLE "core"."organization" ADD CONSTRAINT "organization_next_workspace_number" CHECK ("core"."organization"."next_workspace_number" >= 1);--> statement-breakpoint
CREATE POLICY "access_history_current" ON "core"."access_history" AS PERMISSIVE FOR ALL TO public USING ("core"."access_history"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("core"."access_history"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "workspace_members_current" ON "core"."workspace_members" AS PERMISSIVE FOR ALL TO public USING ("core"."workspace_members"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid and (current_setting('app.workspace_visibility', true) = 'on' or "core"."workspace_members"."workspace_id" = any ((select core.visible_workspaces())::uuid[]))) WITH CHECK ("core"."workspace_members"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid and (current_setting('app.workspace_visibility', true) = 'on' or "core"."workspace_members"."workspace_id" = any ((select core.visible_workspaces())::uuid[])));--> statement-breakpoint
CREATE POLICY "workspace_roles_current" ON "core"."workspace_roles" AS PERMISSIVE FOR ALL TO public USING ("core"."workspace_roles"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("core"."workspace_roles"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "workspaces_read" ON "core"."workspaces" AS PERMISSIVE FOR SELECT TO public USING ("core"."workspaces"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid and (current_setting('app.workspace_visibility', true) = 'on' or (select core.sees_all_workspaces()) or "core"."workspaces"."id" = any ((select core.visible_workspaces())::uuid[])));--> statement-breakpoint
CREATE POLICY "workspaces_insert" ON "core"."workspaces" AS PERMISSIVE FOR INSERT TO public WITH CHECK ("core"."workspaces"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid and (select core.sees_all_workspaces()));--> statement-breakpoint
CREATE POLICY "workspaces_update" ON "core"."workspaces" AS PERMISSIVE FOR UPDATE TO public USING ("core"."workspaces"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid and (select core.sees_all_workspaces())) WITH CHECK ("core"."workspaces"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid and (select core.sees_all_workspaces()));--> statement-breakpoint
CREATE POLICY "workspaces_delete" ON "core"."workspaces" AS PERMISSIVE FOR DELETE TO public USING ("core"."workspaces"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid and (select core.sees_all_workspaces()));