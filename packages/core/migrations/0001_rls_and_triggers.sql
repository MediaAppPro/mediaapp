-- Row-Level Security also applies to the table owner, which is the role the
-- application connects as.
ALTER TABLE "core"."organization" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "core"."membership" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "core"."invitation" FORCE ROW LEVEL SECURITY;--> statement-breakpoint

-- The single instance row.
INSERT INTO "core"."instance" ("id") VALUES (true);--> statement-breakpoint

-- Keeps core.instance.organization_count current in the same transaction, so
-- the instance_organization_limit check refuses a second organization while
-- multi-tenancy is off. The row update also serializes concurrent creation.
CREATE FUNCTION "core"."count_organizations"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    UPDATE "core"."instance" SET "organization_count" = "organization_count" + 1;
  ELSE
    UPDATE "core"."instance" SET "organization_count" = "organization_count" - 1;
  END IF;
  RETURN NULL;
END
$$;--> statement-breakpoint
CREATE TRIGGER "organization_count"
AFTER INSERT OR DELETE ON "core"."organization"
FOR EACH ROW EXECUTE FUNCTION "core"."count_organizations"();--> statement-breakpoint

-- An organization always keeps at least one owner. Checked at commit, so a
-- transaction may hand the role over before removing the previous owner.
CREATE FUNCTION "core"."keep_an_owner"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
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
$$;--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "membership_last_owner"
AFTER UPDATE OR DELETE ON "core"."membership"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION "core"."keep_an_owner"();
