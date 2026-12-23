-- The access history is read in the order its rows were written. `at` is the
-- time the transaction started, the same for every row it writes, and the id
-- is random, so neither gives that order; `seq` does. Rows that exist are
-- numbered by `at`, then id, the order they were shown in, and new rows
-- follow the last of them. No policy lets anyone update this table, so
-- Row-Level Security is relaxed for its owner while they are numbered,
-- inside this migration's transaction only; the policies do not change.
DROP INDEX "core"."access_history_at_idx";--> statement-breakpoint
DROP INDEX "core"."access_history_subject_idx";--> statement-breakpoint
ALTER TABLE "core"."access_history" ADD COLUMN "seq" bigint;--> statement-breakpoint
ALTER TABLE "core"."access_history" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
UPDATE "core"."access_history" h SET "seq" = o."seq"
FROM (
  SELECT "org_id", "id", row_number() OVER (ORDER BY "at", "id") AS "seq"
  FROM "core"."access_history"
) o
WHERE h."org_id" = o."org_id" AND h."id" = o."id";--> statement-breakpoint
ALTER TABLE "core"."access_history" ALTER COLUMN "seq" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "core"."access_history" ALTER COLUMN "seq" ADD GENERATED ALWAYS AS IDENTITY (sequence name "core"."access_history_seq_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1);--> statement-breakpoint
SELECT setval('"core"."access_history_seq_seq"', coalesce(max("seq"), 0) + 1, false) FROM "core"."access_history";--> statement-breakpoint
ALTER TABLE "core"."access_history" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE INDEX "access_history_seq_idx" ON "core"."access_history" USING btree ("org_id","seq");--> statement-breakpoint
CREATE INDEX "access_history_subject_idx" ON "core"."access_history" USING btree ("org_id","subject_type","subject_id","seq");
