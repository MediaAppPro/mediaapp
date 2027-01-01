import type { Database } from "./db/client.ts";
import { emailRecordRetentionJob } from "./email/retention.ts";
import { itemsTrashJob } from "./items/jobs.ts";
import type { DailyJob } from "./modules/daily-jobs.ts";
import { notificationRetentionJob } from "./notifications/retention.ts";

/** Core's daily jobs, run by `createDailyJobs` in the API process. */
export function coreDailyJobs(
  db: Database,
  {
    emailRecordRetentionDays,
  }: {
    /** How many days the record of a sent email is kept. */
    emailRecordRetentionDays: number;
  },
): DailyJob[] {
  return [
    itemsTrashJob(db),
    notificationRetentionJob(db),
    emailRecordRetentionJob(db, emailRecordRetentionDays),
  ];
}
