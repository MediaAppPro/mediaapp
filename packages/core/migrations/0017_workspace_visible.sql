-- Whether the transaction may see the rows of a workspace (module contract,
-- section 20). It is called by the policy of every workspace-level table, so
-- it comes before the tables. True when core marked the transaction as
-- acting for the whole organization (`app.whole_org`, for event handlers,
-- jobs and core's own writes); for an owner or admin of the organization in
-- `app.org_id` (`app.user_id`), for every workspace, archived ones included;
-- for any other member, only for an open workspace they belong to directly.
-- Any other transaction gets false and sees no workspace-level rows.
--
-- Row-Level Security is forced, so it applies here too. While it reads the
-- workspace tables it sets `app.workspace_visibility`, which their policies
-- let through instead of calling it again, and then puts it back. The search
-- path is fixed and every name is qualified.
CREATE FUNCTION "core"."workspace_visible"("workspace" uuid) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  org uuid := nullif(current_setting('app.org_id', true), '')::uuid;
  person uuid := nullif(current_setting('app.user_id', true), '')::uuid;
  inside text := current_setting('app.workspace_visibility', true);
  visible boolean;
BEGIN
  IF org IS NULL THEN
    RETURN false;
  END IF;
  IF current_setting('app.whole_org', true) = 'on' THEN
    RETURN true;
  END IF;
  IF person IS NULL THEN
    RETURN false;
  END IF;
  IF EXISTS (
    SELECT 1 FROM "core"."membership" m
    WHERE m."org_id" = org AND m."user_id" = person
      AND m."role" IN ('owner', 'admin')
  ) THEN
    RETURN true;
  END IF;
  PERFORM set_config('app.workspace_visibility', 'on', true);
  visible := EXISTS (
    SELECT 1
    FROM "core"."workspace_members" wm
    JOIN "core"."workspaces" w
      ON w."org_id" = wm."org_id" AND w."id" = wm."workspace_id"
    WHERE wm."org_id" = org AND wm."workspace_id" = "workspace"
      AND wm."user_id" = person AND w."archived_at" IS NULL
  );
  PERFORM set_config('app.workspace_visibility', coalesce(inside, ''), true);
  RETURN visible;
END
$$;
