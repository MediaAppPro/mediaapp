-- Row-Level Security also applies to the table owner, which is the role the
-- application connects as.
ALTER TABLE "core"."workspace_role_permissions" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "core"."permission_defaults" FORCE ROW LEVEL SECURITY;--> statement-breakpoint

-- An archived workspace role is held by nobody (#105, PR 3): archiving a
-- role that someone still holds in a workspace is refused, and so is giving
-- someone an archived role. The contributor role is never archived either:
-- core gives it to every new member of an organization with one workspace
-- (section 6). Both sides take the same lock on the role first, so an
-- archive and a new holder of the same role never both commit; each then
-- reads the other's committed change. Archived workspaces count: their
-- members keep their roles. (The teams step, #103, adds team roles here.)
CREATE FUNCTION "core"."keep_held_workspace_role"() RETURNS trigger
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
  ) THEN
    RAISE EXCEPTION 'workspace role % is still held', NEW."id"
      USING ERRCODE = 'check_violation', CONSTRAINT = 'workspace_roles_in_use';
  END IF;
  RETURN NEW;
END
$$;--> statement-breakpoint
CREATE TRIGGER "workspace_roles_in_use"
BEFORE UPDATE OF "archived_at" ON "core"."workspace_roles"
FOR EACH ROW
WHEN (OLD."archived_at" IS NULL AND NEW."archived_at" IS NOT NULL)
EXECUTE FUNCTION "core"."keep_held_workspace_role"();--> statement-breakpoint

CREATE FUNCTION "core"."give_open_workspace_role"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('core.workspace_role:' || NEW."role_id"::text, 0));
  IF EXISTS (
    SELECT 1 FROM "core"."workspace_roles" r
    WHERE r."org_id" = NEW."org_id" AND r."id" = NEW."role_id"
      AND r."archived_at" IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'workspace role % is archived', NEW."role_id"
      USING ERRCODE = 'check_violation',
            CONSTRAINT = 'workspace_members_role_open';
  END IF;
  RETURN NEW;
END
$$;--> statement-breakpoint
CREATE TRIGGER "workspace_members_role_open"
BEFORE INSERT OR UPDATE OF "role_id" ON "core"."workspace_members"
FOR EACH ROW EXECUTE FUNCTION "core"."give_open_workspace_role"();
