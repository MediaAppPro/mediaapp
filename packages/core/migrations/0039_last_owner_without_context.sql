-- The last-owner check also holds outside an organization's context (#82).
--
-- `core.keep_an_owner()` first asks whether the organization still exists,
-- because deleting an organization removes its memberships by cascade and
-- must work. Row-Level Security is forced on `core.organization` and
-- `core.membership`, so without `app.org_id`, or with another
-- organization's, it saw neither: the organization looked deleted and the
-- check passed. That is how the cascade from deleting a row of `auth.user`
-- arrives.
--
-- The function now sets `app.org_id` to the organization of the membership
-- that changed, reads the two tables through their ordinary policies, and
-- puts the caller's value back before it returns. No policy changes. It can
-- only run as a trigger, the organization comes from the row and not from
-- the caller, and all it tells is the refusal. When it refuses, the setting
-- goes with the transaction, or the savepoint, that is rolled back.
CREATE OR REPLACE FUNCTION "core"."keep_an_owner"() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  caller_org text := coalesce(current_setting('app.org_id', true), '');
  ownerless boolean;
BEGIN
  -- One check at a time per organization, until commit (see 0008).
  PERFORM pg_advisory_xact_lock(4712002, hashtext(OLD."org_id"::text));
  PERFORM set_config('app.org_id', OLD."org_id"::text, true);
  ownerless :=
    EXISTS (SELECT 1 FROM "core"."organization" WHERE "org_id" = OLD."org_id")
    AND NOT EXISTS (
      SELECT 1 FROM "core"."membership"
      WHERE "org_id" = OLD."org_id" AND "role" = 'owner'
    );
  PERFORM set_config('app.org_id', caller_org, true);
  IF ownerless THEN
    RAISE EXCEPTION 'organization % would have no owner', OLD."org_id"
      USING ERRCODE = 'check_violation', CONSTRAINT = 'membership_last_owner';
  END IF;
  RETURN NULL;
END
$$;
