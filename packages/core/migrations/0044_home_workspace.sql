-- The workspace a new item belongs to (#105, section 4; #172): the one named
-- by `wanted`, or workspace 0 when it is null. It is held against archiving
-- until the transaction ends. A member who belongs to no workspace cannot
-- open workspace 0, so it is read acting for the whole organization.
--
-- It is a function because an item may be created in a module's own
-- transaction, whose other queries must never act for the whole
-- organization: the setting is changed and put back within the one
-- statement, so none of them can run in between. When the read fails, the
-- transaction or savepoint rolls back and the setting with it. It runs with
-- the caller's rights and finds only the organization in `app.org_id`.
CREATE FUNCTION "core"."home_workspace"("wanted" uuid)
RETURNS TABLE ("id" uuid, "archived" boolean)
LANGUAGE plpgsql VOLATILE
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  org uuid := nullif(current_setting('app.org_id', true), '')::uuid;
  previous text := current_setting('app.whole_org', true);
BEGIN
  PERFORM set_config('app.whole_org', 'on', true);
  RETURN QUERY
    SELECT w."id", w."archived_at" IS NOT NULL
    FROM "core"."workspaces" w
    WHERE w."org_id" = org
      AND CASE WHEN "wanted" IS NULL THEN w."number" = 0 ELSE w."id" = "wanted" END
    FOR SHARE;
  PERFORM set_config('app.whole_org', coalesce(previous, ''), true);
END
$$;
