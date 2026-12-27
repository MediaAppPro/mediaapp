-- Every organization has exactly one primary owner, who is one of its owners
-- (#176). Migration 0040 allows at most one (a unique index) and only an
-- owner (a check). What is left is "never none", which this keeps the way
-- `core.keep_an_owner()` keeps the last owner: checked at commit, so a
-- transaction may take the title from one person and then give it to
-- another, or create an organization and then its first membership.
--
-- As in 0039, the function sets `app.org_id` to the organization of the row
-- that changed, reads the two tables through their ordinary policies, and
-- puts the caller's value back. So it also holds for the cascade from
-- deleting a row of `auth.user`, which arrives with no organization set. No
-- lock is needed: the title is on one row, and only a change to that row can
-- leave the organization without one.
CREATE FUNCTION "core"."keep_a_primary_owner"() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  caller_org text := coalesce(current_setting('app.org_id', true), '');
  org uuid;
  without_one boolean;
BEGIN
  IF TG_OP = 'INSERT' THEN
    org := NEW."org_id";
  ELSE
    org := OLD."org_id";
  END IF;
  PERFORM set_config('app.org_id', org::text, true);
  without_one :=
    EXISTS (SELECT 1 FROM "core"."organization" WHERE "org_id" = org)
    AND NOT EXISTS (
      SELECT 1 FROM "core"."membership"
      WHERE "org_id" = org AND "primary_owner"
    );
  PERFORM set_config('app.org_id', caller_org, true);
  IF without_one THEN
    RAISE EXCEPTION 'organization % would have no primary owner', org
      USING ERRCODE = 'check_violation', CONSTRAINT = 'membership_primary_owner';
  END IF;
  RETURN NULL;
END
$$;--> statement-breakpoint
-- After "membership_last_owner" by name, so for the only owner that rule
-- still answers first.
CREATE CONSTRAINT TRIGGER "membership_primary_owner"
AFTER UPDATE OR DELETE ON "core"."membership"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW WHEN (OLD."primary_owner")
EXECUTE FUNCTION "core"."keep_a_primary_owner"();--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "organization_primary_owner"
AFTER INSERT ON "core"."organization"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION "core"."keep_a_primary_owner"();--> statement-breakpoint

-- In every organization that already exists, the owner with the earliest
-- membership becomes the primary owner; of two at the same moment, the one
-- with the lowest id. No access history is written for this. An organization
-- left with no owner before 0039 has no one to choose and stays without one.
-- The organizations are read with Row-Level Security relaxed for the owner
-- of the table, inside this migration's transaction only.
ALTER TABLE "core"."organization" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
DO $$
DECLARE
  org uuid;
BEGIN
  FOR org IN SELECT "org_id" FROM "core"."organization" LOOP
    PERFORM set_config('app.org_id', org::text, true);
    UPDATE "core"."membership" SET "primary_owner" = true
    WHERE "org_id" = org AND "user_id" = (
      SELECT m."user_id" FROM "core"."membership" m
      WHERE m."org_id" = org AND m."role" = 'owner'
      ORDER BY m."created_at", m."user_id"
      LIMIT 1
    );
  END LOOP;
  PERFORM set_config('app.org_id', '', true);
END
$$;--> statement-breakpoint
ALTER TABLE "core"."organization" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
-- Run the checks these updates queued now: a later migration in the same
-- transaction could not alter the table while they wait.
SET CONSTRAINTS "core"."membership_last_owner" IMMEDIATE;--> statement-breakpoint
SET CONSTRAINTS "core"."membership_last_owner" DEFERRED;
