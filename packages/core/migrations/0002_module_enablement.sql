CREATE TABLE "core"."organization_module" (
	"org_id" uuid NOT NULL,
	"module_id" text NOT NULL,
	"enabled" boolean NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "organization_module_org_id_module_id_pk" PRIMARY KEY("org_id","module_id")
);
--> statement-breakpoint
ALTER TABLE "core"."organization_module" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "core"."organization_module" ADD CONSTRAINT "organization_module_org_id_organization_org_id_fk" FOREIGN KEY ("org_id") REFERENCES "core"."organization"("org_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE POLICY "organization_module_current" ON "core"."organization_module" AS PERMISSIVE FOR ALL TO public USING ("core"."organization_module"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("core"."organization_module"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);