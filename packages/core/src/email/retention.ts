import { sql } from "drizzle-orm";
import type { Database } from "../db/client.ts";
import type { DailyJob } from "../modules/daily-jobs.ts";

/**
 * Deletes the records of emails older than `days`, of every kind and in
 * every organization, except those that still wait to be sent (#202). Each
 * batch is its own short transaction under the retention setting. Returns
 * how many it deleted.
 */
export async function deleteExpiredEmailRecords(
  db: Database,
  days: number,
  { batchSize = 1_000 }: { batchSize?: number } = {},
): Promise<number> {
  let total = 0;
  for (;;) {
    const deleted = await db.transaction(async (tx) => {
      await tx.execute(
        sql`select set_config('app.email_retention', 'on', true)`,
      );
      const result = await tx.execute(sql`
        delete from core.email_deliveries
        where id in (
          select id from core.email_deliveries
          where created_at < now() - make_interval(days => ${days})
            and status <> 'queued'
          limit ${batchSize}
        )`);
      return result.rowCount ?? 0;
    });
    total += deleted;
    if (deleted < batchSize) return total;
  }
}

/** The daily job that applies the retention. */
export function emailRecordRetentionJob(db: Database, days: number): DailyJob {
  return {
    name: "core.email-record-retention",
    at: "03:45",
    run: () => deleteExpiredEmailRecords(db, days),
  };
}
