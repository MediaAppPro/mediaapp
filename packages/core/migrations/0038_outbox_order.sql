-- The relay claims the outbox in the order its rows were written.
-- `created_at` is the time the transaction started, the same for every row
-- it writes, so it does not give that order; `seq` does. Rows still waiting
-- are numbered by `created_at`, then id, and new rows follow the last of
-- them. They are read and written as the relay does, through its policy,
-- inside this migration's transaction only; the policies do not change.
ALTER TABLE "core"."outbox" ADD COLUMN "seq" bigint;--> statement-breakpoint
SELECT set_config('app.outbox_relay', 'on', true);--> statement-breakpoint
UPDATE "core"."outbox" o SET "seq" = n."seq"
FROM (
  SELECT "id", row_number() OVER (ORDER BY "created_at", "id") AS "seq"
  FROM "core"."outbox"
) n
WHERE o."id" = n."id";--> statement-breakpoint
ALTER TABLE "core"."outbox" ALTER COLUMN "seq" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "core"."outbox" ALTER COLUMN "seq" ADD GENERATED ALWAYS AS IDENTITY (sequence name "core"."outbox_seq_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1);--> statement-breakpoint
SELECT setval('"core"."outbox_seq_seq"', coalesce(max("seq"), 0) + 1, false) FROM "core"."outbox";--> statement-breakpoint
SELECT set_config('app.outbox_relay', '', true);--> statement-breakpoint
CREATE INDEX "outbox_seq_idx" ON "core"."outbox" USING btree ("seq");
