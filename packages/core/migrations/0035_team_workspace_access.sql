-- Teams give access (#103, step 4): a member also sees the open workspaces
-- their active teams are members of, through a role that is open. As
-- before, owners, admins and core see every workspace, and the list is
-- computed once per statement: every policy reads it through a scalar
-- subquery, an InitPlan.
--
-- The team tables are read under their own Row-Level Security, which is
-- forced: `core.team` and `core.team_member` are readable by every member
-- of the organization, and `core.team_workspace` lets this read through
-- while `app.workspace_visibility` is on, as `core.workspace_members` does.
-- An archived team, a team whose role is archived and an archived workspace
-- give nothing; the rows stay, so restoring the team brings the same
-- workspaces back.
CREATE OR REPLACE FUNCTION "core"."visible_workspaces"() RETURNS uuid[]
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  org uuid := nullif(current_setting('app.org_id', true), '')::uuid;
  person uuid := nullif(current_setting('app.user_id', true), '')::uuid;
  inside text := current_setting('app.workspace_visibility', true);
  everything boolean := "core"."sees_all_workspaces"();
  visible uuid[];
BEGIN
  -- Already inside this function: it is reading the workspace tables, whose
  -- policies let that read through. Whatever order PostgreSQL evaluates the
  -- policy's conditions in, a call from there must never read the tables
  -- again, or it would call itself without end; the empty list is enough,
  -- because the read it serves is let through anyway.
  IF inside = 'on' THEN
    RETURN '{}';
  END IF;
  IF org IS NULL OR (NOT everything AND person IS NULL) THEN
    RETURN '{}';
  END IF;
  PERFORM set_config('app.workspace_visibility', 'on', true);
  IF everything THEN
    SELECT coalesce(array_agg(w."id"), '{}') INTO visible
    FROM "core"."workspaces" w
    WHERE w."org_id" = org;
  ELSE
    SELECT coalesce(array_agg(w."id"), '{}') INTO visible
    FROM "core"."workspaces" w
    WHERE w."org_id" = org AND w."archived_at" IS NULL
      AND (
        EXISTS (
          SELECT 1 FROM "core"."workspace_members" wm
          WHERE wm."org_id" = org AND wm."workspace_id" = w."id"
            AND wm."user_id" = person
        )
        OR EXISTS (
          SELECT 1 FROM "core"."team_member" tm
          JOIN "core"."team" t
            ON t."org_id" = tm."org_id" AND t."id" = tm."team_id"
           AND t."archived_at" IS NULL
          JOIN "core"."team_workspace" tw
            ON tw."org_id" = tm."org_id" AND tw."team_id" = tm."team_id"
          JOIN "core"."workspace_roles" r
            ON r."org_id" = tw."org_id" AND r."id" = tw."role_id"
           AND r."archived_at" IS NULL
          WHERE tm."org_id" = org AND tm."user_id" = person
            AND tw."workspace_id" = w."id"
        )
      );
  END IF;
  PERFORM set_config('app.workspace_visibility', coalesce(inside, ''), true);
  RETURN visible;
END
$$;
