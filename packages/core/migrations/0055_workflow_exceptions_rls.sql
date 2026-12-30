-- What a manager's exceptions need besides 0054 (#173). An exception also
-- writes that it made the step as it is.
CREATE OR REPLACE TRIGGER "workflow_run_steps_fixed"
BEFORE UPDATE ON "core"."workflow_run_steps"
FOR EACH ROW EXECUTE FUNCTION "core"."keep_other_columns"('state', 'assignee_id', 'outcome', 'finished_at', 'by_exception');--> statement-breakpoint

-- The update policy of the runs lets a rejected one change, so that a
-- rejection can be lifted. A policy does not see the row before and after a
-- change together, so this says what the change may be: the workflow runs
-- again. One that is done or cancelled stays so.
CREATE FUNCTION "core"."rejected_only_lifted"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'a rejected workflow only starts to run again'
    USING ERRCODE = 'check_violation', CONSTRAINT = TG_NAME;
END
$$;--> statement-breakpoint
CREATE TRIGGER "workflow_runs_lifted"
BEFORE UPDATE ON "core"."workflow_runs"
FOR EACH ROW WHEN (OLD.state = 'rejected' AND NEW.state <> 'running')
EXECUTE FUNCTION "core"."rejected_only_lifted"();
