CREATE TABLE "core"."module_setting" (
	"org_id" uuid NOT NULL,
	"module_id" text NOT NULL,
	"values" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"secrets" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "module_setting_org_id_module_id_pk" PRIMARY KEY("org_id","module_id")
);
--> statement-breakpoint
ALTER TABLE "core"."module_setting" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "core"."module_setting" ADD CONSTRAINT "module_setting_org_id_organization_org_id_fk" FOREIGN KEY ("org_id") REFERENCES "core"."organization"("org_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE POLICY "module_setting_current" ON "core"."module_setting" AS PERMISSIVE FOR ALL TO public USING ("core"."module_setting"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("core"."module_setting"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);