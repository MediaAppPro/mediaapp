import { sql } from "drizzle-orm";
import type { Database } from "../db/client.ts";
import { NOTIFICATION_RETENTION_DAYS } from "../db/schema.ts";
import type { DailyJob } from "../modules/daily-jobs.ts";

export { NOTIFICATION_RETENTION_DAYS };

/**
 * Deletes notifications older than the retention period, read or not, in
 * every organization (#92, decision 2). Each batch is its own short
 * transaction under the retention setting, which reaches only rows that old.
 * Returns how many it deleted.
 */
export async function deleteExpiredNotifications(
  db: Database,
  { batchSize = 1_000 }: { batchSize?: number } = {},
): Promise<number> {
  let total = 0;
  for (;;) {
    const deleted = await db.transaction(async (tx) => {
      await tx.execute(
        sql`select set_config('app.notification_retention', 'on', true)`,
      );
      const result = await tx.execute(sql`
        delete from core.notifications
        where id in (
          select id from core.notifications
          where created_at < now() - make_interval(days => ${NOTIFICATION_RETENTION_DAYS})
          limit ${batchSize}
        )`);
      return result.rowCount ?? 0;
    });
    total += deleted;
    if (deleted < batchSize) return total;
  }
}

/** The daily job that applies the retention. */
export function notificationRetentionJob(db: Database): DailyJob {
  return {
    name: "core.notification-retention",
    at: "03:15",
    run: () => deleteExpiredNotifications(db),
  };
}
