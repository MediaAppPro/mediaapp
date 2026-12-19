-- Row-Level Security also applies to the table owner, which is the role the
-- application connects as.
ALTER TABLE "core"."team" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "core"."team_member" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "core"."team_workspace" FORCE ROW LEVEL SECURITY;--> statement-breakpoint

-- A team in a workspace holds an open role, and is itself open (#103): an
-- archived team gives no access and cannot be added to a workspace or have
-- its role changed; an archived role is held by nobody. Each side takes the
-- lock its counterpart takes (archiving the role, archiving the team)
-- before it reads, so the two never both commit; each then reads the
-- other's committed change. The lock on a role is the one
-- `core.keep_held_workspace_role()` and `core.give_open_workspace_role()`
-- take.
CREATE FUNCTION "core"."give_open_team_workspace"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('core.team:' || NEW."team_id"::text, 0));
  PERFORM pg_advisory_xact_lock(hashtextextended('core.workspace_role:' || NEW."role_id"::text, 0));
  IF EXISTS (
    SELECT 1 FROM "core"."team" t
    WHERE t."org_id" = NEW."org_id" AND t."id" = NEW."team_id"
      AND t."archived_at" IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'team % is archived', NEW."team_id"
      USING ERRCODE = 'check_violation',
            CONSTRAINT = 'team_workspace_team_open';
  END IF;
  IF EXISTS (
    SELECT 1 FROM "core"."workspace_roles" r
    WHERE r."org_id" = NEW."org_id" AND r."id" = NEW."role_id"
      AND r."archived_at" IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'workspace role % is archived', NEW."role_id"
      USING ERRCODE = 'check_violation',
            CONSTRAINT = 'team_workspace_role_open';
  END IF;
  RETURN NEW;
END
$$;--> statement-breakpoint
CREATE TRIGGER "team_workspace_open"
BEFORE INSERT OR UPDATE OF "team_id", "workspace_id", "role_id" ON "core"."team_workspace"
FOR EACH ROW EXECUTE FUNCTION "core"."give_open_team_workspace"();--> statement-breakpoint

-- Archiving a team takes the same lock, so a workspace being given to it at
-- that moment either commits first, and the team is archived with it (its
-- grants stop, its rows stay for a restore), or sees the team archived and
-- is refused.
CREATE FUNCTION "core"."lock_archived_team"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('core.team:' || NEW."id"::text, 0));
  RETURN NEW;
END
$$;--> statement-breakpoint
CREATE TRIGGER "team_archived_lock"
BEFORE UPDATE OF "archived_at" ON "core"."team"
FOR EACH ROW
WHEN (OLD."archived_at" IS NULL AND NEW."archived_at" IS NOT NULL)
EXECUTE FUNCTION "core"."lock_archived_team"();--> statement-breakpoint

-- A role held by any team in any workspace cannot be archived either (#103,
-- decision 12): an archived team and a team with no members count, so
-- restoring a team always brings back a role that is still open. Otherwise
-- as before: the contributor role is never archived, and a role a person
-- holds directly cannot be.
CREATE OR REPLACE FUNCTION "core"."keep_held_workspace_role"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."key" = 'contributor' THEN
    RAISE EXCEPTION 'the contributor role cannot be archived'
      USING ERRCODE = 'check_violation',
            CONSTRAINT = 'workspace_roles_contributor_kept';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('core.workspace_role:' || NEW."id"::text, 0));
  IF EXISTS (
    SELECT 1 FROM "core"."workspace_members" m
    WHERE m."org_id" = NEW."org_id" AND m."role_id" = NEW."id"
  ) OR EXISTS (
    SELECT 1 FROM "core"."team_workspace" t
    WHERE t."org_id" = NEW."org_id" AND t."role_id" = NEW."id"
  ) THEN
    RAISE EXCEPTION 'workspace role % is still held', NEW."id"
      USING ERRCODE = 'check_violation', CONSTRAINT = 'workspace_roles_in_use';
  END IF;
  RETURN NEW;
END
$$;
