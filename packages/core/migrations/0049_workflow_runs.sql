CREATE TABLE "core"."workflow_run_steps" (
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"run_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"position" integer NOT NULL,
	"state" text NOT NULL,
	"assignee_id" uuid,
	"outcome" text,
	"entered_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	CONSTRAINT "workflow_run_steps_org_id_id_pk" PRIMARY KEY("org_id","id"),
	CONSTRAINT "workflow_run_steps_position" CHECK ("core"."workflow_run_steps"."position" >= 1),
	CONSTRAINT "workflow_run_steps_state" CHECK ("core"."workflow_run_steps"."state" in ('waiting', 'claimed', 'done', 'skipped', 'returned', 'failed')),
	CONSTRAINT "workflow_run_steps_finished" CHECK (("core"."workflow_run_steps"."finished_at" is null) = ("core"."workflow_run_steps"."state" in ('waiting', 'claimed'))),
	CONSTRAINT "workflow_run_steps_outcome" CHECK ("core"."workflow_run_steps"."outcome" is null or "core"."workflow_run_steps"."finished_at" is not null)
);
--> statement-breakpoint
ALTER TABLE "core"."workflow_run_steps" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "core"."workflow_runs" (
	"id" uuid NOT NULL,
	"org_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"definition_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"state" text NOT NULL,
	"position" integer NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ended_at" timestamp with time zone,
	CONSTRAINT "workflow_runs_org_id_id_pk" PRIMARY KEY("org_id","id"),
	CONSTRAINT "workflow_runs_item_unique" UNIQUE("org_id","id","item_id"),
	CONSTRAINT "workflow_runs_state" CHECK ("core"."workflow_runs"."state" in ('running', 'done', 'rejected', 'cancelled')),
	CONSTRAINT "workflow_runs_position" CHECK ("core"."workflow_runs"."position" >= 1),
	CONSTRAINT "workflow_runs_ended" CHECK (("core"."workflow_runs"."ended_at" is null) = ("core"."workflow_runs"."state" = 'running'))
);
--> statement-breakpoint
ALTER TABLE "core"."workflow_runs" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "core"."workflow_run_steps" ADD CONSTRAINT "workflow_run_steps_org_id_organization_org_id_fk" FOREIGN KEY ("org_id") REFERENCES "core"."organization"("org_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."workflow_run_steps" ADD CONSTRAINT "workflow_run_steps_assignee_id_user_id_fk" FOREIGN KEY ("assignee_id") REFERENCES "auth"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."workflow_run_steps" ADD CONSTRAINT "workflow_run_steps_run_fk" FOREIGN KEY ("org_id","run_id","item_id") REFERENCES "core"."workflow_runs"("org_id","id","item_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."workflow_runs" ADD CONSTRAINT "workflow_runs_org_id_organization_org_id_fk" FOREIGN KEY ("org_id") REFERENCES "core"."organization"("org_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."workflow_runs" ADD CONSTRAINT "workflow_runs_item_fk" FOREIGN KEY ("org_id","item_id") REFERENCES "core"."items"("org_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."workflow_runs" ADD CONSTRAINT "workflow_runs_version_fk" FOREIGN KEY ("org_id","definition_id","version") REFERENCES "core"."workflow_versions"("org_id","definition_id","version") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "workflow_run_steps_run_idx" ON "core"."workflow_run_steps" USING btree ("org_id","run_id","entered_at");--> statement-breakpoint
CREATE UNIQUE INDEX "workflow_run_steps_open_unique" ON "core"."workflow_run_steps" USING btree ("org_id","run_id") WHERE "core"."workflow_run_steps"."finished_at" is null;--> statement-breakpoint
CREATE INDEX "workflow_runs_item_idx" ON "core"."workflow_runs" USING btree ("org_id","item_id");--> statement-breakpoint
CREATE UNIQUE INDEX "workflow_runs_running_unique" ON "core"."workflow_runs" USING btree ("org_id","item_id") WHERE "core"."workflow_runs"."state" = 'running';--> statement-breakpoint
CREATE POLICY "workflow_run_steps_read" ON "core"."workflow_run_steps" AS PERMISSIVE FOR SELECT TO public USING ("core"."workflow_run_steps"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid and exists (select 1 from core.items i where i.org_id = "core"."workflow_run_steps"."org_id" and i.id = "core"."workflow_run_steps"."item_id"));--> statement-breakpoint
CREATE POLICY "workflow_run_steps_insert" ON "core"."workflow_run_steps" AS PERMISSIVE FOR INSERT TO public WITH CHECK ("core"."workflow_run_steps"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "workflow_runs_read" ON "core"."workflow_runs" AS PERMISSIVE FOR SELECT TO public USING ("core"."workflow_runs"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid and exists (select 1 from core.items i where i.org_id = "core"."workflow_runs"."org_id" and i.id = "core"."workflow_runs"."item_id"));--> statement-breakpoint
CREATE POLICY "workflow_runs_insert" ON "core"."workflow_runs" AS PERMISSIVE FOR INSERT TO public WITH CHECK ("core"."workflow_runs"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);