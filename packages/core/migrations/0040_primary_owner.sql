ALTER TABLE "core"."access_history" DROP CONSTRAINT "access_history_subject_type";--> statement-breakpoint
ALTER TABLE "core"."membership" ADD COLUMN "primary_owner" boolean DEFAULT false NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "membership_one_primary_owner" ON "core"."membership" USING btree ("org_id") WHERE "core"."membership"."primary_owner";--> statement-breakpoint
ALTER TABLE "core"."access_history" ADD CONSTRAINT "access_history_subject_type" CHECK ("core"."access_history"."subject_type" in ('organization', 'workspace', 'workspace_role', 'team'));--> statement-breakpoint
ALTER TABLE "core"."membership" ADD CONSTRAINT "membership_primary_owner_role" CHECK (not "core"."membership"."primary_owner" or "core"."membership"."role" = 'owner');