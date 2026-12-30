-- Row-Level Security also applies to the table owner, which is the role the
-- application connects as (#173). The history has no policy that allows an
-- update or a delete.
ALTER TABLE "core"."workflow_history" FORCE ROW LEVEL SECURITY;--> statement-breakpoint

-- The update policies of runs and their steps say which rows change; a policy
-- cannot say which columns. This refuses a change of any column but the ones
-- named when the trigger is made, so a run stays with its item and on the
-- version it started with, and a step stays the step it is.
CREATE FUNCTION "core"."keep_other_columns"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF to_jsonb(NEW) - TG_ARGV::text[] IS DISTINCT FROM to_jsonb(OLD) - TG_ARGV::text[] THEN
    RAISE EXCEPTION 'only % of core.% change', array_to_string(TG_ARGV, ', '), TG_TABLE_NAME
      USING ERRCODE = 'check_violation', CONSTRAINT = TG_NAME;
  END IF;
  RETURN NEW;
END
$$;--> statement-breakpoint
CREATE TRIGGER "workflow_runs_fixed"
BEFORE UPDATE ON "core"."workflow_runs"
FOR EACH ROW EXECUTE FUNCTION "core"."keep_other_columns"('state', 'position', 'ended_at');--> statement-breakpoint
CREATE TRIGGER "workflow_run_steps_fixed"
BEFORE UPDATE ON "core"."workflow_run_steps"
FOR EACH ROW EXECUTE FUNCTION "core"."keep_other_columns"('state', 'assignee_id', 'outcome', 'finished_at');
