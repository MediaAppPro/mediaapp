-- Row-Level Security also applies to the table owner, which is the role the
-- application connects as (#173). The versions, their steps and the people
-- of a step have no policy that allows an update or a delete, so with this
-- nothing the application runs can change a version once it is written.
ALTER TABLE "core"."workflow_definitions" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "core"."workflow_versions" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "core"."workflow_steps" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "core"."workflow_step_people" FORCE ROW LEVEL SECURITY;
