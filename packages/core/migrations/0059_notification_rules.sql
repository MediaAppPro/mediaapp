-- The organization's rules for notifications (#202): what it decides for each
-- type in each channel, each person's choice per channel, and how email
-- reaches them. No row means what the channel starts at, so nothing changes
-- for anyone until someone sets something.
CREATE TABLE "core"."notification_email_choices" (
	"org_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"frequency" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "notification_email_choices_org_id_user_id_pk" PRIMARY KEY("org_id","user_id"),
	CONSTRAINT "notification_email_choices_frequency" CHECK ("core"."notification_email_choices"."frequency" in ('each', 'daily', 'weekly'))
);
--> statement-breakpoint
ALTER TABLE "core"."notification_email_choices" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "core"."notification_rules" (
	"org_id" uuid NOT NULL,
	"type" text NOT NULL,
	"channel" text NOT NULL,
	"rule" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "notification_rules_org_id_type_channel_pk" PRIMARY KEY("org_id","type","channel"),
	CONSTRAINT "notification_rules_type" CHECK (length("core"."notification_rules"."type") <= 128),
	CONSTRAINT "notification_rules_channel" CHECK ("core"."notification_rules"."channel" ~ '^[a-z][a-z0-9_]*$' and length("core"."notification_rules"."channel") <= 32),
	CONSTRAINT "notification_rules_rule" CHECK ("core"."notification_rules"."rule" in ('on', 'optional', 'required', 'off'))
);
--> statement-breakpoint
ALTER TABLE "core"."notification_rules" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
-- Every choice made so far was about the inbox, the one channel there was. The
-- default fills the existing rows and is then dropped: a new row names its
-- channel.
ALTER TABLE "core"."notification_preferences" ADD COLUMN "channel" text DEFAULT 'inbox' NOT NULL;--> statement-breakpoint
ALTER TABLE "core"."notification_preferences" ALTER COLUMN "channel" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "core"."notification_preferences" DROP CONSTRAINT "notification_preferences_org_id_user_id_type_pk";--> statement-breakpoint
ALTER TABLE "core"."notification_preferences" ADD CONSTRAINT "notification_preferences_org_id_user_id_type_channel_pk" PRIMARY KEY("org_id","user_id","type","channel");--> statement-breakpoint
ALTER TABLE "core"."notification_email_choices" ADD CONSTRAINT "notification_email_choices_org_id_organization_org_id_fk" FOREIGN KEY ("org_id") REFERENCES "core"."organization"("org_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."notification_email_choices" ADD CONSTRAINT "notification_email_choices_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "auth"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."notification_rules" ADD CONSTRAINT "notification_rules_org_id_organization_org_id_fk" FOREIGN KEY ("org_id") REFERENCES "core"."organization"("org_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."notification_preferences" ADD CONSTRAINT "notification_preferences_channel" CHECK ("core"."notification_preferences"."channel" ~ '^[a-z][a-z0-9_]*$' and length("core"."notification_preferences"."channel") <= 32);--> statement-breakpoint
CREATE POLICY "notification_email_choices_own" ON "core"."notification_email_choices" AS PERMISSIVE FOR ALL TO public USING ("core"."notification_email_choices"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid and "core"."notification_email_choices"."user_id" = nullif(current_setting('app.user_id', true), '')::uuid) WITH CHECK ("core"."notification_email_choices"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid and "core"."notification_email_choices"."user_id" = nullif(current_setting('app.user_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "notification_rules_read" ON "core"."notification_rules" AS PERMISSIVE FOR SELECT TO public USING ("core"."notification_rules"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "notification_rules_insert" ON "core"."notification_rules" AS PERMISSIVE FOR INSERT TO public WITH CHECK ("core"."notification_rules"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid and (select core.sees_all_workspaces()));--> statement-breakpoint
CREATE POLICY "notification_rules_update" ON "core"."notification_rules" AS PERMISSIVE FOR UPDATE TO public USING ("core"."notification_rules"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid and (select core.sees_all_workspaces())) WITH CHECK ("core"."notification_rules"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid and (select core.sees_all_workspaces()));--> statement-breakpoint
CREATE POLICY "notification_rules_delete" ON "core"."notification_rules" AS PERMISSIVE FOR DELETE TO public USING ("core"."notification_rules"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid and (select core.sees_all_workspaces()));