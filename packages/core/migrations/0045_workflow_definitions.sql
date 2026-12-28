CREATE TABLE "core"."workflow_definitions" (
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"type_id" uuid NOT NULL,
	"programme_id" uuid,
	"current_version" integer DEFAULT 1 NOT NULL,
	"active" boolean DEFAULT false NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "workflow_definitions_org_id_id_pk" PRIMARY KEY("org_id","id"),
	CONSTRAINT "workflow_definitions_subject_unique" UNIQUE NULLS NOT DISTINCT("org_id","type_id","programme_id"),
	CONSTRAINT "workflow_definitions_current_version" CHECK ("core"."workflow_definitions"."current_version" >= 1)
);
--> statement-breakpoint
ALTER TABLE "core"."workflow_definitions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "core"."workflow_step_people" (
	"org_id" uuid NOT NULL,
	"definition_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"position" integer NOT NULL,
	"programme_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	CONSTRAINT "workflow_step_people_pk" PRIMARY KEY("org_id","definition_id","version","position","programme_id")
);
--> statement-breakpoint
ALTER TABLE "core"."workflow_step_people" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "core"."workflow_steps" (
	"org_id" uuid NOT NULL,
	"definition_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"position" integer NOT NULL,
	"step_type" text NOT NULL,
	"settings" jsonb NOT NULL,
	"performer" text,
	"team_id" uuid,
	"user_id" uuid,
	"return_to" integer,
	CONSTRAINT "workflow_steps_org_id_definition_id_version_position_pk" PRIMARY KEY("org_id","definition_id","version","position"),
	CONSTRAINT "workflow_steps_position" CHECK ("core"."workflow_steps"."position" >= 1),
	CONSTRAINT "workflow_steps_settings" CHECK (jsonb_typeof("core"."workflow_steps"."settings") = 'object'),
	CONSTRAINT "workflow_steps_performer" CHECK ("core"."workflow_steps"."performer" in ('team', 'anyone', 'assigned', 'person')),
	CONSTRAINT "workflow_steps_team" CHECK (("core"."workflow_steps"."team_id" is not null) = (coalesce("core"."workflow_steps"."performer", '') in ('team', 'assigned'))),
	CONSTRAINT "workflow_steps_person" CHECK (("core"."workflow_steps"."user_id" is not null) = (coalesce("core"."workflow_steps"."performer", '') = 'person')),
	CONSTRAINT "workflow_steps_return_to" CHECK ("core"."workflow_steps"."return_to" >= 1 and "core"."workflow_steps"."return_to" < "core"."workflow_steps"."position")
);
--> statement-breakpoint
ALTER TABLE "core"."workflow_steps" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "core"."workflow_versions" (
	"org_id" uuid NOT NULL,
	"definition_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "workflow_versions_org_id_definition_id_version_pk" PRIMARY KEY("org_id","definition_id","version"),
	CONSTRAINT "workflow_versions_version" CHECK ("core"."workflow_versions"."version" >= 1)
);
--> statement-breakpoint
ALTER TABLE "core"."workflow_versions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "core"."workflow_definitions" ADD CONSTRAINT "workflow_definitions_org_id_organization_org_id_fk" FOREIGN KEY ("org_id") REFERENCES "core"."organization"("org_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."workflow_definitions" ADD CONSTRAINT "workflow_definitions_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "auth"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."workflow_definitions" ADD CONSTRAINT "workflow_definitions_type_fk" FOREIGN KEY ("org_id","type_id") REFERENCES "core"."item_types"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."workflow_definitions" ADD CONSTRAINT "workflow_definitions_programme_fk" FOREIGN KEY ("org_id","programme_id") REFERENCES "core"."item_programmes"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."workflow_step_people" ADD CONSTRAINT "workflow_step_people_org_id_organization_org_id_fk" FOREIGN KEY ("org_id") REFERENCES "core"."organization"("org_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."workflow_step_people" ADD CONSTRAINT "workflow_step_people_step_fk" FOREIGN KEY ("org_id","definition_id","version","position") REFERENCES "core"."workflow_steps"("org_id","definition_id","version","position") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."workflow_step_people" ADD CONSTRAINT "workflow_step_people_programme_fk" FOREIGN KEY ("org_id","programme_id") REFERENCES "core"."item_programmes"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."workflow_steps" ADD CONSTRAINT "workflow_steps_org_id_organization_org_id_fk" FOREIGN KEY ("org_id") REFERENCES "core"."organization"("org_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."workflow_steps" ADD CONSTRAINT "workflow_steps_version_fk" FOREIGN KEY ("org_id","definition_id","version") REFERENCES "core"."workflow_versions"("org_id","definition_id","version") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."workflow_steps" ADD CONSTRAINT "workflow_steps_team_fk" FOREIGN KEY ("org_id","team_id") REFERENCES "core"."team"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."workflow_versions" ADD CONSTRAINT "workflow_versions_org_id_organization_org_id_fk" FOREIGN KEY ("org_id") REFERENCES "core"."organization"("org_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."workflow_versions" ADD CONSTRAINT "workflow_versions_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "auth"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."workflow_versions" ADD CONSTRAINT "workflow_versions_definition_fk" FOREIGN KEY ("org_id","definition_id") REFERENCES "core"."workflow_definitions"("org_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE POLICY "workflow_definitions_read" ON "core"."workflow_definitions" AS PERMISSIVE FOR SELECT TO public USING ("core"."workflow_definitions"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "workflow_definitions_insert" ON "core"."workflow_definitions" AS PERMISSIVE FOR INSERT TO public WITH CHECK ("core"."workflow_definitions"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid and (select core.sees_all_workspaces()));--> statement-breakpoint
CREATE POLICY "workflow_definitions_update" ON "core"."workflow_definitions" AS PERMISSIVE FOR UPDATE TO public USING ("core"."workflow_definitions"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid and (select core.sees_all_workspaces())) WITH CHECK ("core"."workflow_definitions"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid and (select core.sees_all_workspaces()));--> statement-breakpoint
CREATE POLICY "workflow_step_people_read" ON "core"."workflow_step_people" AS PERMISSIVE FOR SELECT TO public USING ("core"."workflow_step_people"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "workflow_step_people_insert" ON "core"."workflow_step_people" AS PERMISSIVE FOR INSERT TO public WITH CHECK ("core"."workflow_step_people"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid and (select core.sees_all_workspaces()) and exists (select 1 from core.workflow_versions v where v.org_id = "core"."workflow_step_people"."org_id" and v.definition_id = "core"."workflow_step_people"."definition_id" and v.version = "core"."workflow_step_people"."version" and v.created_at = now()));--> statement-breakpoint
CREATE POLICY "workflow_steps_read" ON "core"."workflow_steps" AS PERMISSIVE FOR SELECT TO public USING ("core"."workflow_steps"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "workflow_steps_insert" ON "core"."workflow_steps" AS PERMISSIVE FOR INSERT TO public WITH CHECK ("core"."workflow_steps"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid and (select core.sees_all_workspaces()) and exists (select 1 from core.workflow_versions v where v.org_id = "core"."workflow_steps"."org_id" and v.definition_id = "core"."workflow_steps"."definition_id" and v.version = "core"."workflow_steps"."version" and v.created_at = now()));--> statement-breakpoint
CREATE POLICY "workflow_versions_read" ON "core"."workflow_versions" AS PERMISSIVE FOR SELECT TO public USING ("core"."workflow_versions"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "workflow_versions_insert" ON "core"."workflow_versions" AS PERMISSIVE FOR INSERT TO public WITH CHECK ("core"."workflow_versions"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid and (select core.sees_all_workspaces()));