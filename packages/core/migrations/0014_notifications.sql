CREATE TABLE "core"."notification_mutes" (
	"org_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"group_key" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "notification_mutes_org_id_user_id_group_key_pk" PRIMARY KEY("org_id","user_id","group_key"),
	CONSTRAINT "notification_mutes_group_key" CHECK (length("core"."notification_mutes"."group_key") <= 200)
);
--> statement-breakpoint
ALTER TABLE "core"."notification_mutes" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "core"."notification_preferences" (
	"org_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"type" text NOT NULL,
	"enabled" boolean NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "notification_preferences_org_id_user_id_type_pk" PRIMARY KEY("org_id","user_id","type"),
	CONSTRAINT "notification_preferences_type" CHECK (length("core"."notification_preferences"."type") <= 128)
);
--> statement-breakpoint
ALTER TABLE "core"."notification_preferences" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "core"."notifications" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"type" text NOT NULL,
	"module_id" text NOT NULL,
	"actor_id" uuid,
	"params" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"target" jsonb,
	"group_key" text,
	"source_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"read_at" timestamp with time zone,
	CONSTRAINT "notifications_type" CHECK (length("core"."notifications"."type") <= 128),
	CONSTRAINT "notifications_params" CHECK (jsonb_typeof("core"."notifications"."params") = 'object' and octet_length("core"."notifications"."params"::text) <= 8192),
	CONSTRAINT "notifications_target" CHECK ("core"."notifications"."target" is null or octet_length("core"."notifications"."target"::text) <= 2048),
	CONSTRAINT "notifications_group_key" CHECK (length("core"."notifications"."group_key") <= 200)
);
--> statement-breakpoint
ALTER TABLE "core"."notifications" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "core"."notification_mutes" ADD CONSTRAINT "notification_mutes_org_id_organization_org_id_fk" FOREIGN KEY ("org_id") REFERENCES "core"."organization"("org_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."notification_mutes" ADD CONSTRAINT "notification_mutes_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "auth"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."notification_preferences" ADD CONSTRAINT "notification_preferences_org_id_organization_org_id_fk" FOREIGN KEY ("org_id") REFERENCES "core"."organization"("org_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."notification_preferences" ADD CONSTRAINT "notification_preferences_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "auth"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."notifications" ADD CONSTRAINT "notifications_org_id_organization_org_id_fk" FOREIGN KEY ("org_id") REFERENCES "core"."organization"("org_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."notifications" ADD CONSTRAINT "notifications_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "auth"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."notifications" ADD CONSTRAINT "notifications_actor_id_user_id_fk" FOREIGN KEY ("actor_id") REFERENCES "auth"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "notifications_source_idx" ON "core"."notifications" USING btree ("user_id","source_id");--> statement-breakpoint
CREATE INDEX "notifications_inbox_idx" ON "core"."notifications" USING btree ("org_id","user_id","created_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "notifications_unread_idx" ON "core"."notifications" USING btree ("org_id","user_id","module_id") WHERE "core"."notifications"."read_at" is null;--> statement-breakpoint
CREATE INDEX "notifications_created_idx" ON "core"."notifications" USING btree ("created_at");--> statement-breakpoint
CREATE POLICY "notification_mutes_own" ON "core"."notification_mutes" AS PERMISSIVE FOR ALL TO public USING ("core"."notification_mutes"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid and "core"."notification_mutes"."user_id" = nullif(current_setting('app.user_id', true), '')::uuid) WITH CHECK ("core"."notification_mutes"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid and "core"."notification_mutes"."user_id" = nullif(current_setting('app.user_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "notification_mutes_deliver" ON "core"."notification_mutes" AS PERMISSIVE FOR SELECT TO public USING (current_setting('app.notification_delivery', true) = 'on' and "core"."notification_mutes"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "notification_preferences_own" ON "core"."notification_preferences" AS PERMISSIVE FOR ALL TO public USING ("core"."notification_preferences"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid and "core"."notification_preferences"."user_id" = nullif(current_setting('app.user_id', true), '')::uuid) WITH CHECK ("core"."notification_preferences"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid and "core"."notification_preferences"."user_id" = nullif(current_setting('app.user_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "notification_preferences_deliver" ON "core"."notification_preferences" AS PERMISSIVE FOR SELECT TO public USING (current_setting('app.notification_delivery', true) = 'on' and "core"."notification_preferences"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "notifications_read" ON "core"."notifications" AS PERMISSIVE FOR SELECT TO public USING ("core"."notifications"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid and "core"."notifications"."user_id" = nullif(current_setting('app.user_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "notifications_update" ON "core"."notifications" AS PERMISSIVE FOR UPDATE TO public USING ("core"."notifications"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid and "core"."notifications"."user_id" = nullif(current_setting('app.user_id', true), '')::uuid) WITH CHECK ("core"."notifications"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid and "core"."notifications"."user_id" = nullif(current_setting('app.user_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "notifications_delete" ON "core"."notifications" AS PERMISSIVE FOR DELETE TO public USING ("core"."notifications"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid and "core"."notifications"."user_id" = nullif(current_setting('app.user_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "notifications_deliver" ON "core"."notifications" AS PERMISSIVE FOR INSERT TO public WITH CHECK (current_setting('app.notification_delivery', true) = 'on' and "core"."notifications"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "notifications_retention_read" ON "core"."notifications" AS PERMISSIVE FOR SELECT TO public USING (current_setting('app.notification_retention', true) = 'on' and "core"."notifications"."created_at" < now() - make_interval(days => 90));--> statement-breakpoint
CREATE POLICY "notifications_retention_delete" ON "core"."notifications" AS PERMISSIVE FOR DELETE TO public USING (current_setting('app.notification_retention', true) = 'on' and "core"."notifications"."created_at" < now() - make_interval(days => 90));