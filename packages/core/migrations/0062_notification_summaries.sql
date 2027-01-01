CREATE TABLE "core"."notification_summary_items" (
	"org_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"source_id" uuid NOT NULL,
	"frequency" text NOT NULL,
	"type" text NOT NULL,
	"module_id" text NOT NULL,
	"actor_id" uuid,
	"params" jsonb NOT NULL,
	"target" jsonb,
	"workspace_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"email_id" uuid,
	CONSTRAINT "notification_summary_items_user_id_source_id_pk" PRIMARY KEY("user_id","source_id"),
	CONSTRAINT "notification_summary_items_frequency" CHECK ("core"."notification_summary_items"."frequency" in ('daily', 'weekly')),
	CONSTRAINT "notification_summary_items_type" CHECK (length("core"."notification_summary_items"."type") <= 128),
	CONSTRAINT "notification_summary_items_params" CHECK (jsonb_typeof("core"."notification_summary_items"."params") = 'object' and octet_length("core"."notification_summary_items"."params"::text) <= 8192),
	CONSTRAINT "notification_summary_items_target" CHECK ("core"."notification_summary_items"."target" is null or octet_length("core"."notification_summary_items"."target"::text) <= 2048)
);
--> statement-breakpoint
ALTER TABLE "core"."notification_summary_items" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "core"."notification_summary_times" (
	"org_id" uuid PRIMARY KEY NOT NULL,
	"hour" smallint DEFAULT 8 NOT NULL,
	"time_zone" text DEFAULT 'UTC' NOT NULL,
	"weekday" smallint DEFAULT 1 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "notification_summary_times_hour" CHECK ("core"."notification_summary_times"."hour" between 0 and 23),
	CONSTRAINT "notification_summary_times_time_zone" CHECK (length("core"."notification_summary_times"."time_zone") between 1 and 64),
	CONSTRAINT "notification_summary_times_weekday" CHECK ("core"."notification_summary_times"."weekday" between 1 and 7)
);
--> statement-breakpoint
ALTER TABLE "core"."notification_summary_times" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "core"."notification_summary_items" ADD CONSTRAINT "notification_summary_items_org_id_organization_org_id_fk" FOREIGN KEY ("org_id") REFERENCES "core"."organization"("org_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."notification_summary_items" ADD CONSTRAINT "notification_summary_items_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "auth"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."notification_summary_items" ADD CONSTRAINT "notification_summary_items_actor_id_user_id_fk" FOREIGN KEY ("actor_id") REFERENCES "auth"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."notification_summary_items" ADD CONSTRAINT "notification_summary_items_email_id_email_deliveries_id_fk" FOREIGN KEY ("email_id") REFERENCES "core"."email_deliveries"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."notification_summary_items" ADD CONSTRAINT "notification_summary_items_workspace_fk" FOREIGN KEY ("org_id","workspace_id") REFERENCES "core"."workspaces"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."notification_summary_times" ADD CONSTRAINT "notification_summary_times_org_id_organization_org_id_fk" FOREIGN KEY ("org_id") REFERENCES "core"."organization"("org_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "notification_summary_items_waiting_idx" ON "core"."notification_summary_items" USING btree ("org_id","frequency","created_at") WHERE "core"."notification_summary_items"."email_id" is null;--> statement-breakpoint
CREATE INDEX "notification_summary_items_email_idx" ON "core"."notification_summary_items" USING btree ("email_id");--> statement-breakpoint
CREATE POLICY "notification_email_choices_deliver" ON "core"."notification_email_choices" AS PERMISSIVE FOR SELECT TO public USING (current_setting('app.notification_delivery', true) = 'on' and "core"."notification_email_choices"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "notifications_summaries_read" ON "core"."notifications" AS PERMISSIVE FOR SELECT TO public USING (current_setting('app.notification_summaries', true) = 'on' and "core"."notifications"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "notification_summary_items_own" ON "core"."notification_summary_items" AS PERMISSIVE FOR SELECT TO public USING ("core"."notification_summary_items"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid and "core"."notification_summary_items"."user_id" = nullif(current_setting('app.user_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "notification_summary_items_deliver_read" ON "core"."notification_summary_items" AS PERMISSIVE FOR SELECT TO public USING (current_setting('app.notification_delivery', true) = 'on' and "core"."notification_summary_items"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "notification_summary_items_deliver" ON "core"."notification_summary_items" AS PERMISSIVE FOR INSERT TO public WITH CHECK (current_setting('app.notification_delivery', true) = 'on' and "core"."notification_summary_items"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "notification_summary_items_find" ON "core"."notification_summary_items" AS PERMISSIVE FOR SELECT TO public USING (current_setting('app.notification_summaries', true) = 'on');--> statement-breakpoint
CREATE POLICY "notification_summary_items_queue" ON "core"."notification_summary_items" AS PERMISSIVE FOR UPDATE TO public USING (current_setting('app.notification_summaries', true) = 'on' and "core"."notification_summary_items"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK (current_setting('app.notification_summaries', true) = 'on' and "core"."notification_summary_items"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "notification_summary_items_remove" ON "core"."notification_summary_items" AS PERMISSIVE FOR DELETE TO public USING (current_setting('app.notification_summaries', true) = 'on' and "core"."notification_summary_items"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "notification_summary_times_read" ON "core"."notification_summary_times" AS PERMISSIVE FOR SELECT TO public USING ("core"."notification_summary_times"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "notification_summary_times_insert" ON "core"."notification_summary_times" AS PERMISSIVE FOR INSERT TO public WITH CHECK ("core"."notification_summary_times"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid and (select core.sees_all_workspaces()));--> statement-breakpoint
CREATE POLICY "notification_summary_times_update" ON "core"."notification_summary_times" AS PERMISSIVE FOR UPDATE TO public USING ("core"."notification_summary_times"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid and (select core.sees_all_workspaces())) WITH CHECK ("core"."notification_summary_times"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid and (select core.sees_all_workspaces()));--> statement-breakpoint
CREATE POLICY "notification_summary_times_delete" ON "core"."notification_summary_times" AS PERMISSIVE FOR DELETE TO public USING ("core"."notification_summary_times"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid and (select core.sees_all_workspaces()));