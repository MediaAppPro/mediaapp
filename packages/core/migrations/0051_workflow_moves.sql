CREATE TABLE "core"."workflow_history" (
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"run_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"position" integer NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	"seq" bigint GENERATED ALWAYS AS IDENTITY (sequence name "core"."workflow_history_seq_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"actor_id" uuid,
	"action" text NOT NULL,
	"details" jsonb DEFAULT '{}'::jsonb NOT NULL,
	CONSTRAINT "workflow_history_org_id_id_pk" PRIMARY KEY("org_id","id")
);
--> statement-breakpoint
ALTER TABLE "core"."workflow_history" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "core"."workflow_history" ADD CONSTRAINT "workflow_history_org_id_organization_org_id_fk" FOREIGN KEY ("org_id") REFERENCES "core"."organization"("org_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."workflow_history" ADD CONSTRAINT "workflow_history_actor_id_user_id_fk" FOREIGN KEY ("actor_id") REFERENCES "auth"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."workflow_history" ADD CONSTRAINT "workflow_history_run_fk" FOREIGN KEY ("org_id","run_id","item_id") REFERENCES "core"."workflow_runs"("org_id","id","item_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "workflow_history_run_idx" ON "core"."workflow_history" USING btree ("org_id","run_id","seq");--> statement-breakpoint
CREATE POLICY "workflow_run_steps_update" ON "core"."workflow_run_steps" AS PERMISSIVE FOR UPDATE TO public USING ("core"."workflow_run_steps"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid and exists (select 1 from core.items i where i.org_id = "core"."workflow_run_steps"."org_id" and i.id = "core"."workflow_run_steps"."item_id") and "core"."workflow_run_steps"."finished_at" is null) WITH CHECK ("core"."workflow_run_steps"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid and "core"."workflow_run_steps"."state" in ('waiting', 'claimed', 'done'));--> statement-breakpoint
CREATE POLICY "workflow_runs_update" ON "core"."workflow_runs" AS PERMISSIVE FOR UPDATE TO public USING ("core"."workflow_runs"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid and exists (select 1 from core.items i where i.org_id = "core"."workflow_runs"."org_id" and i.id = "core"."workflow_runs"."item_id") and "core"."workflow_runs"."state" = 'running') WITH CHECK ("core"."workflow_runs"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid and "core"."workflow_runs"."state" in ('running', 'done'));--> statement-breakpoint
CREATE POLICY "workflow_history_read" ON "core"."workflow_history" AS PERMISSIVE FOR SELECT TO public USING ("core"."workflow_history"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid and exists (select 1 from core.items i where i.org_id = "core"."workflow_history"."org_id" and i.id = "core"."workflow_history"."item_id"));--> statement-breakpoint
CREATE POLICY "workflow_history_insert" ON "core"."workflow_history" AS PERMISSIVE FOR INSERT TO public WITH CHECK ("core"."workflow_history"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);