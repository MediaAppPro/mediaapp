-- Row-Level Security also applies to the table owner, which is the role the
-- application connects as.
ALTER TABLE "core"."notifications" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "core"."notification_preferences" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "core"."notification_mutes" FORCE ROW LEVEL SECURITY;
