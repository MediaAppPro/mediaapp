-- The last-owner check runs at commit. Two transactions that each remove or
-- demote one of the last two owners would both run it before either has
-- committed, each still seeing the other's owner, and both would pass. A
-- transaction-level advisory lock on the organization makes the second wait
-- until the first has committed; its check then reads the committed state
-- and refuses. The two-key form keeps these locks apart from the single-key
-- migration lock; the first key is fixed, the second is the organization.
CREATE OR REPLACE FUNCTION "core"."keep_an_owner"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(4712002, hashtext(OLD."org_id"::text));
  IF EXISTS (SELECT 1 FROM "core"."organization" WHERE "org_id" = OLD."org_id")
     AND NOT EXISTS (
       SELECT 1 FROM "core"."membership"
       WHERE "org_id" = OLD."org_id" AND "role" = 'owner'
     ) THEN
    RAISE EXCEPTION 'organization % would have no owner', OLD."org_id"
      USING ERRCODE = 'check_violation', CONSTRAINT = 'membership_last_owner';
  END IF;
  RETURN NULL;
END
$$;
