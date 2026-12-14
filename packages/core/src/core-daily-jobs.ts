import type { Database } from "./db/client.ts";
import { itemsTrashJob } from "./items/jobs.ts";
import type { DailyJob } from "./modules/daily-jobs.ts";
import { notificationRetentionJob } from "./notifications/retention.ts";

/** Core's daily jobs, run by `createDailyJobs` in the API process. */
export function coreDailyJobs(db: Database): DailyJob[] {
  return [itemsTrashJob(db), notificationRetentionJob(db)];
}
