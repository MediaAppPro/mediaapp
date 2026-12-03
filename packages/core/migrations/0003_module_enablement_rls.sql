-- Row-Level Security also applies to the table owner, which is the role the
-- application connects as.
ALTER TABLE "core"."organization_module" FORCE ROW LEVEL SECURITY;
