CREATE TABLE "core"."email_deliveries" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"type" text NOT NULL,
	"recipient" text NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"error_code" text,
	"reply_code" integer,
	"sending_until" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"sent_at" timestamp with time zone,
	"failed_at" timestamp with time zone,
	CONSTRAINT "email_deliveries_status" CHECK ("core"."email_deliveries"."status" in ('queued', 'sent', 'failed')),
	CONSTRAINT "email_deliveries_type" CHECK (length("core"."email_deliveries"."type") <= 64),
	CONSTRAINT "email_deliveries_recipient" CHECK (length("core"."email_deliveries"."recipient") <= 254),
	CONSTRAINT "email_deliveries_error_code" CHECK (length("core"."email_deliveries"."error_code") <= 128)
);
--> statement-breakpoint
ALTER TABLE "core"."email_deliveries" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "core"."email_deliveries" ADD CONSTRAINT "email_deliveries_org_id_organization_org_id_fk" FOREIGN KEY ("org_id") REFERENCES "core"."organization"("org_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "email_deliveries_org_idx" ON "core"."email_deliveries" USING btree ("org_id","created_at");--> statement-breakpoint
CREATE POLICY "email_deliveries_read" ON "core"."email_deliveries" AS PERMISSIVE FOR SELECT TO public USING ("core"."email_deliveries"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "email_deliveries_insert" ON "core"."email_deliveries" AS PERMISSIVE FOR INSERT TO public WITH CHECK ("core"."email_deliveries"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "email_deliveries_update" ON "core"."email_deliveries" AS PERMISSIVE FOR UPDATE TO public USING ("core"."email_deliveries"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("core"."email_deliveries"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);