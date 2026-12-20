-- Who may write who is in a workspace (#103): `core.workspace_members` and
-- `core.team_workspace` are written only in a workspace that
-- `core.managed_workspaces()` lists, the workspaces where the transaction
-- holds `workspace.members.manage` through its direct role there or the open
-- role of an active team. Owners, admins and core acting for the whole
-- organization get every workspace. Like `core.visible_workspaces()`, every
-- policy reads it through a scalar subquery, an InitPlan, so it runs once
-- per statement. Reading both tables stays as it was.
--
-- This does not replace the checks of #119 in the routes: a manager still
-- may not change their own role or their own team's, give a role with a
-- permission they do not hold, or change or remove a member or team whose
-- role does. The database only stops a member who may not manage a
-- workspace from writing who is in it.
--
-- Core's writes that act for a member run as the whole organization and
-- keep working: the creator joining workspace 0, joining on accepting an
-- invitation (its workspace, or the only open one) and filling the only
-- workspace. Leaving the organization removes the rows through the foreign
-- key from `core.membership`, which Row-Level Security does not check.
CREATE FUNCTION "core"."managed_workspaces"() RETURNS uuid[]
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  org uuid := nullif(current_setting('app.org_id', true), '')::uuid;
  person uuid := nullif(current_setting('app.user_id', true), '')::uuid;
  inside text := current_setting('app.workspace_visibility', true);
  everything boolean := "core"."sees_all_workspaces"();
  managed uuid[];
BEGIN
  -- Called from inside `core.visible_workspaces()` or itself: the reads it
  -- serves are let through, and no write happens there.
  IF inside = 'on' THEN
    RETURN '{}';
  END IF;
  IF org IS NULL OR (NOT everything AND person IS NULL) THEN
    RETURN '{}';
  END IF;
  PERFORM set_config('app.workspace_visibility', 'on', true);
  IF everything THEN
    SELECT coalesce(array_agg(w."id"), '{}') INTO managed
    FROM "core"."workspaces" w
    WHERE w."org_id" = org;
  ELSE
    SELECT coalesce(array_agg(w."id"), '{}') INTO managed
    FROM "core"."workspaces" w
    WHERE w."org_id" = org AND w."archived_at" IS NULL
      AND EXISTS (
        SELECT 1 FROM "core"."workspace_role_permissions" p
        WHERE p."org_id" = org
          AND p."permission" = 'workspace.members.manage'
          AND p."role_id" IN (
            SELECT wm."role_id" FROM "core"."workspace_members" wm
            WHERE wm."org_id" = org AND wm."workspace_id" = w."id"
              AND wm."user_id" = person
            UNION
            SELECT tw."role_id" FROM "core"."team_member" tm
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
  RETURN managed;
END
$$;
--> statement-breakpoint
DROP POLICY "team_workspace_current" ON "core"."team_workspace" CASCADE;--> statement-breakpoint
DROP POLICY "workspace_members_current" ON "core"."workspace_members" CASCADE;--> statement-breakpoint
CREATE POLICY "team_workspace_read" ON "core"."team_workspace" AS PERMISSIVE FOR SELECT TO public USING ("core"."team_workspace"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid and (current_setting('app.workspace_visibility', true) = 'on' or "core"."team_workspace"."workspace_id" = any ((select core.visible_workspaces())::uuid[])));--> statement-breakpoint
CREATE POLICY "team_workspace_insert" ON "core"."team_workspace" AS PERMISSIVE FOR INSERT TO public WITH CHECK ("core"."team_workspace"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid and "core"."team_workspace"."workspace_id" = any ((select core.visible_workspaces())::uuid[]) and "core"."team_workspace"."workspace_id" = any ((select core.managed_workspaces())::uuid[]));--> statement-breakpoint
CREATE POLICY "team_workspace_update" ON "core"."team_workspace" AS PERMISSIVE FOR UPDATE TO public USING ("core"."team_workspace"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid and "core"."team_workspace"."workspace_id" = any ((select core.visible_workspaces())::uuid[]) and "core"."team_workspace"."workspace_id" = any ((select core.managed_workspaces())::uuid[])) WITH CHECK ("core"."team_workspace"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid and "core"."team_workspace"."workspace_id" = any ((select core.visible_workspaces())::uuid[]) and "core"."team_workspace"."workspace_id" = any ((select core.managed_workspaces())::uuid[]));--> statement-breakpoint
CREATE POLICY "team_workspace_delete" ON "core"."team_workspace" AS PERMISSIVE FOR DELETE TO public USING ("core"."team_workspace"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid and "core"."team_workspace"."workspace_id" = any ((select core.visible_workspaces())::uuid[]) and "core"."team_workspace"."workspace_id" = any ((select core.managed_workspaces())::uuid[]));--> statement-breakpoint
CREATE POLICY "workspace_members_read" ON "core"."workspace_members" AS PERMISSIVE FOR SELECT TO public USING ("core"."workspace_members"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid and (current_setting('app.workspace_visibility', true) = 'on' or "core"."workspace_members"."workspace_id" = any ((select core.visible_workspaces())::uuid[])));--> statement-breakpoint
CREATE POLICY "workspace_members_insert" ON "core"."workspace_members" AS PERMISSIVE FOR INSERT TO public WITH CHECK ("core"."workspace_members"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid and "core"."workspace_members"."workspace_id" = any ((select core.visible_workspaces())::uuid[]) and "core"."workspace_members"."workspace_id" = any ((select core.managed_workspaces())::uuid[]));--> statement-breakpoint
CREATE POLICY "workspace_members_update" ON "core"."workspace_members" AS PERMISSIVE FOR UPDATE TO public USING ("core"."workspace_members"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid and "core"."workspace_members"."workspace_id" = any ((select core.visible_workspaces())::uuid[]) and "core"."workspace_members"."workspace_id" = any ((select core.managed_workspaces())::uuid[])) WITH CHECK ("core"."workspace_members"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid and "core"."workspace_members"."workspace_id" = any ((select core.visible_workspaces())::uuid[]) and "core"."workspace_members"."workspace_id" = any ((select core.managed_workspaces())::uuid[]));--> statement-breakpoint
CREATE POLICY "workspace_members_delete" ON "core"."workspace_members" AS PERMISSIVE FOR DELETE TO public USING ("core"."workspace_members"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid and "core"."workspace_members"."workspace_id" = any ((select core.visible_workspaces())::uuid[]) and "core"."workspace_members"."workspace_id" = any ((select core.managed_workspaces())::uuid[]));