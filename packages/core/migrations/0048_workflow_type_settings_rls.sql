-- Row-Level Security also applies to the table owner, which is the role the
-- application connects as (#173).
ALTER TABLE "core"."workflow_type_settings" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
-- How an item type uses its workflow in a workspace, `optional` or
-- `required`, or null when it is free (#173). Only the workspace's managers
-- may read the settings, and a member who belongs to no workspace creates
-- items in workspace 0, which they cannot open. So this one value is read
-- acting for the whole organization.
--
-- As in `core.home_workspace()`, the setting is changed and put back within
-- the one statement, because it may run in a module's own transaction, whose
-- other queries must never act for the whole organization. When the read
-- fails, the transaction or savepoint rolls back and the setting with it. It
-- runs with the caller's rights and finds only the organization in
-- `app.org_id`.
CREATE FUNCTION "core"."workflow_type_mode"("workspace" uuid, "type" uuid)
RETURNS text
LANGUAGE plpgsql STABLE
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  org uuid := nullif(current_setting('app.org_id', true), '')::uuid;
  previous text := current_setting('app.whole_org', true);
  found_mode text;
BEGIN
  PERFORM set_config('app.whole_org', 'on', true);
  SELECT s."mode" INTO found_mode
  FROM "core"."workflow_type_settings" s
  WHERE s."org_id" = org AND s."workspace_id" = "workspace" AND s."type_id" = "type";
  PERFORM set_config('app.whole_org', coalesce(previous, ''), true);
  RETURN found_mode;
END
$$;
