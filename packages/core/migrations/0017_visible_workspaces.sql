-- The workspaces whose rows the transaction may see (module contract,
-- section 20). The policy of every workspace-level table compares its
-- `workspace_id` with this list through a scalar subquery, which PostgreSQL
-- runs once per statement (an InitPlan), not once per row. It comes before
-- the tables because their policies name it.
--
-- Every workspace of the organization in `app.org_id` when core marked the
-- transaction as acting for the whole organization (`app.whole_org`, for
-- event handlers, jobs and core's own writes) or when `app.user_id` is an
-- owner or admin of it, archived workspaces included; for any other member,
-- the open workspaces they belong to directly. Without an organization or a
-- user it is empty, so the transaction sees no workspace-level rows.
--
-- Row-Level Security is forced, so it applies here too. While it reads the
-- workspace tables it sets `app.workspace_visibility`, which their policies
-- let through instead of calling it again, and then puts it back. The search
-- path is fixed and every name is qualified.
--
-- `core.sees_all_workspaces()` is the first half on its own: whether the
-- transaction sees every workspace of the organization. The policy of
-- `core.workspaces` asks it too: reading, so an owner, an admin or core can
-- see a new workspace, which no list read before the write can contain; and
-- writing, which only they may do.
CREATE FUNCTION "core"."sees_all_workspaces"() RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  org uuid := nullif(current_setting('app.org_id', true), '')::uuid;
  person uuid := nullif(current_setting('app.user_id', true), '')::uuid;
BEGIN
  IF org IS NULL THEN
    RETURN false;
  END IF;
  IF current_setting('app.whole_org', true) = 'on' THEN
    RETURN true;
  END IF;
  RETURN person IS NOT NULL AND EXISTS (
    SELECT 1 FROM "core"."membership" m
    WHERE m."org_id" = org AND m."user_id" = person
      AND m."role" IN ('owner', 'admin')
  );
END
$$;--> statement-breakpoint
CREATE FUNCTION "core"."visible_workspaces"() RETURNS uuid[]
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
    FROM "core"."workspace_members" wm
    JOIN "core"."workspaces" w
      ON w."org_id" = wm."org_id" AND w."id" = wm."workspace_id"
    WHERE wm."org_id" = org AND wm."user_id" = person
      AND w."archived_at" IS NULL;
  END IF;
  PERFORM set_config('app.workspace_visibility', coalesce(inside, ''), true);
  RETURN visible;
END
$$;
