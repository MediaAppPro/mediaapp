-- Row-Level Security also applies to the table owner, which is the role the
-- application connects as.
ALTER TABLE "core"."workspaces" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "core"."workspace_roles" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "core"."workspace_members" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "core"."access_history" FORCE ROW LEVEL SECURITY;--> statement-breakpoint

-- Workspace 0 is never deleted (#105, decision 14), except by the cascade
-- from deleting its organization: by then the organization row is gone. A
-- workspace's number never changes either, so an old link never points at a
-- different workspace and workspace 0 cannot lose its protection by being
-- renumbered.
CREATE FUNCTION "core"."keep_main_workspace"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW."number" <> OLD."number" THEN
      RAISE EXCEPTION 'a workspace number never changes'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'workspaces_number_fixed';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD."number" = 0
     AND EXISTS (SELECT 1 FROM "core"."organization" WHERE "org_id" = OLD."org_id") THEN
    RAISE EXCEPTION 'workspace 0 of organization % cannot be deleted', OLD."org_id"
      USING ERRCODE = 'check_violation', CONSTRAINT = 'workspaces_main_kept';
  END IF;
  RETURN OLD;
END
$$;--> statement-breakpoint
CREATE TRIGGER "workspaces_main_kept"
BEFORE DELETE OR UPDATE OF "number" ON "core"."workspaces"
FOR EACH ROW EXECUTE FUNCTION "core"."keep_main_workspace"();--> statement-breakpoint

-- Every organization that already exists gets workspace 0 and the starting
-- roles, and every member joins workspace 0 as contributor, owners and
-- admins included: they hold every workspace permission through their
-- organization role (#105, section 6). No access history is written
-- for this. New organizations get the same when they are created. The
-- organizations are read with Row-Level Security relaxed for the owner,
-- inside this migration's transaction only, and each row is written with its
-- organization set, acting for the whole organization, so the policies
-- above check it.
ALTER TABLE "core"."organization" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
DO $$
DECLARE
  org uuid;
  main uuid;
BEGIN
  FOR org IN SELECT "org_id" FROM "core"."organization" LOOP
    PERFORM set_config('app.org_id', org::text, true);
    PERFORM set_config('app.whole_org', 'on', true);
    INSERT INTO "core"."workspaces" ("org_id", "key", "number", "position")
    VALUES (org, 'default', 0, 0)
    RETURNING "id" INTO main;
    INSERT INTO "core"."workspace_roles" ("org_id", "key", "position")
    VALUES (org, 'manager', 0), (org, 'contributor', 1), (org, 'reviewer', 2);
    INSERT INTO "core"."workspace_members"
      ("org_id", "workspace_id", "user_id", "role_id")
    SELECT org, main, m."user_id", r."id"
    FROM "core"."membership" m
    JOIN "core"."workspace_roles" r
      ON r."org_id" = org AND r."key" = 'contributor'
    WHERE m."org_id" = org;
  END LOOP;
  PERFORM set_config('app.org_id', '', true);
  PERFORM set_config('app.whole_org', '', true);
END
$$;--> statement-breakpoint
ALTER TABLE "core"."organization" FORCE ROW LEVEL SECURITY;
