-- Row-Level Security also applies to the table owner, which is the role the
-- application connects as. No policy allows a delete, so delivery records
-- are kept permanently.
ALTER TABLE "core"."email_deliveries" FORCE ROW LEVEL SECURITY;
