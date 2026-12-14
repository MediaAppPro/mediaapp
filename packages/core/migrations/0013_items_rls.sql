-- Row-Level Security also applies to the table owner, which is the role the
-- application connects as.
ALTER TABLE "core"."item_types" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "core"."item_link_kinds" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "core"."item_programmes" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "core"."items" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "core"."item_history" FORCE ROW LEVEL SECURITY;--> statement-breakpoint

-- The default types and kinds for the organizations that already exist; new
-- organizations get them when they are created. The organizations are read
-- with Row-Level Security relaxed for the owner, inside this migration's
-- transaction only, and each row is written with its organization set, so
-- the policies above check it.
ALTER TABLE "core"."organization" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
DO $$
DECLARE
  org uuid;
BEGIN
  FOR org IN SELECT "org_id" FROM "core"."organization" LOOP
    PERFORM set_config('app.org_id', org::text, true);
    INSERT INTO "core"."item_types" ("org_id", "key", "position")
    SELECT org, d.key, d.position
    FROM (VALUES ('episode', 0), ('video', 1), ('reel', 2), ('podcast', 3),
                 ('promo', 4), ('clip', 5)) AS d(key, position)
    ON CONFLICT DO NOTHING;
    INSERT INTO "core"."item_link_kinds" ("org_id", "key", "position")
    SELECT org, d.key, d.position
    FROM (VALUES ('cut', 0), ('version', 1), ('teaser', 2), ('translation', 3),
                 ('correction', 4)) AS d(key, position)
    ON CONFLICT DO NOTHING;
  END LOOP;
  PERFORM set_config('app.org_id', '', true);
END
$$;--> statement-breakpoint
ALTER TABLE "core"."organization" FORCE ROW LEVEL SECURITY;
