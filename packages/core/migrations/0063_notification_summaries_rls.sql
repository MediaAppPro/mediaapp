-- Row-Level Security also applies to the table owner, which is the role the
-- application connects as (#202).
ALTER TABLE "core"."notification_summary_times" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "core"."notification_summary_items" FORCE ROW LEVEL SECURITY;
