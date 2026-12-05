-- Row-Level Security also applies to the table owner, which is the role the
-- application connects as.
ALTER TABLE "core"."outbox" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "core"."parked_job" FORCE ROW LEVEL SECURITY;
