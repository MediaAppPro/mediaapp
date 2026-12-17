-- A workspace on notifications and invitations (#105, step 9). An inbox row
-- of a workspace-scoped type stores the workspace it is about; an
-- invitation may name a workspace and a role there, both or neither. Both
-- columns are nullable and existing rows keep null: organization-level
-- notifications, and invitations that name no workspace. The foreign keys
-- include `org_id`, so neither can name another organization's workspace or
-- role. The tables keep their own policies (by recipient, by organization):
-- see `CORE_WORKSPACE_POLICY_EXEMPT`.
ALTER TABLE "core"."invitation" ADD COLUMN "workspace_id" uuid;--> statement-breakpoint
ALTER TABLE "core"."invitation" ADD COLUMN "workspace_role_id" uuid;--> statement-breakpoint
ALTER TABLE "core"."notifications" ADD COLUMN "workspace_id" uuid;--> statement-breakpoint
ALTER TABLE "core"."invitation" ADD CONSTRAINT "invitation_workspace_fk" FOREIGN KEY ("org_id","workspace_id") REFERENCES "core"."workspaces"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."invitation" ADD CONSTRAINT "invitation_workspace_role_fk" FOREIGN KEY ("org_id","workspace_role_id") REFERENCES "core"."workspace_roles"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."notifications" ADD CONSTRAINT "notifications_workspace_fk" FOREIGN KEY ("org_id","workspace_id") REFERENCES "core"."workspaces"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."invitation" ADD CONSTRAINT "invitation_workspace_role" CHECK (("core"."invitation"."workspace_id" is null) = ("core"."invitation"."workspace_role_id" is null));