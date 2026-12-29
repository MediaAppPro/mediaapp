-- Row-Level Security also applies to the table owner, which is the role the
-- application connects as (#173). No policy allows an update or a delete:
-- a run stays on the version it started with, and goes only with its item.
ALTER TABLE "core"."workflow_runs" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "core"."workflow_run_steps" FORCE ROW LEVEL SECURITY;
