CREATE TABLE "core"."outbox" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"name" text NOT NULL,
	"body" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"available_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "outbox_kind" CHECK ("core"."outbox"."kind" in ('event', 'job'))
);
--> statement-breakpoint
ALTER TABLE "core"."outbox" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "core"."parked_job" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"module_id" text NOT NULL,
	"name" text NOT NULL,
	"policy" text NOT NULL,
	"data" jsonb,
	"progress" jsonb,
	"queued_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone,
	"parked_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "parked_job_policy" CHECK ("core"."parked_job"."policy" in ('expire', 'resume', 'hold'))
);
--> statement-breakpoint
ALTER TABLE "core"."parked_job" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "core"."outbox" ADD CONSTRAINT "outbox_org_id_organization_org_id_fk" FOREIGN KEY ("org_id") REFERENCES "core"."organization"("org_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."parked_job" ADD CONSTRAINT "parked_job_org_id_organization_org_id_fk" FOREIGN KEY ("org_id") REFERENCES "core"."organization"("org_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "outbox_available_idx" ON "core"."outbox" USING btree ("available_at");--> statement-breakpoint
CREATE INDEX "parked_job_module_idx" ON "core"."parked_job" USING btree ("org_id","module_id");--> statement-breakpoint
CREATE POLICY "outbox_current" ON "core"."outbox" AS PERMISSIVE FOR ALL TO public USING ("core"."outbox"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("core"."outbox"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "outbox_relay" ON "core"."outbox" AS PERMISSIVE FOR ALL TO public USING (current_setting('app.outbox_relay', true) = 'on') WITH CHECK (current_setting('app.outbox_relay', true) = 'on');--> statement-breakpoint
CREATE POLICY "parked_job_current" ON "core"."parked_job" AS PERMISSIVE FOR ALL TO public USING ("core"."parked_job"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("core"."parked_job"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);