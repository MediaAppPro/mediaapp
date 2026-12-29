CREATE TABLE "core"."workflow_type_settings" (
	"org_id" uuid NOT NULL,
	"workspace_id" uuid NOT NULL,
	"type_id" uuid NOT NULL,
	"mode" text NOT NULL,
	"updated_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "workflow_type_settings_org_id_workspace_id_type_id_pk" PRIMARY KEY("org_id","workspace_id","type_id"),
	CONSTRAINT "workflow_type_settings_mode" CHECK ("core"."workflow_type_settings"."mode" in ('optional', 'required'))
);
--> statement-breakpoint
ALTER TABLE "core"."workflow_type_settings" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "core"."workflow_type_settings" ADD CONSTRAINT "workflow_type_settings_org_id_organization_org_id_fk" FOREIGN KEY ("org_id") REFERENCES "core"."organization"("org_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."workflow_type_settings" ADD CONSTRAINT "workflow_type_settings_updated_by_user_id_fk" FOREIGN KEY ("updated_by") REFERENCES "auth"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."workflow_type_settings" ADD CONSTRAINT "workflow_type_settings_workspace_fk" FOREIGN KEY ("org_id","workspace_id") REFERENCES "core"."workspaces"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."workflow_type_settings" ADD CONSTRAINT "workflow_type_settings_type_fk" FOREIGN KEY ("org_id","type_id") REFERENCES "core"."item_types"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE POLICY "workflow_type_settings_managed" ON "core"."workflow_type_settings" AS PERMISSIVE FOR ALL TO public USING ("core"."workflow_type_settings"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid and "core"."workflow_type_settings"."workspace_id" = any ((select core.visible_workspaces())::uuid[]) and "core"."workflow_type_settings"."workspace_id" = any ((select core.managed_workspaces())::uuid[])) WITH CHECK ("core"."workflow_type_settings"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid and "core"."workflow_type_settings"."workspace_id" = any ((select core.visible_workspaces())::uuid[]) and "core"."workflow_type_settings"."workspace_id" = any ((select core.managed_workspaces())::uuid[]));