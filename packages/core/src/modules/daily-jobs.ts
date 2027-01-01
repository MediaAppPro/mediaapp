import { Queue, Worker } from "bullmq";
import type { Redis } from "ioredis";
import { reportJobFailures } from "../error-reporting/jobs.ts";
import {
  type ErrorReporter,
  noopErrorReporter,
} from "../error-reporting/reporter.ts";
import type { ModuleLogger } from "./manifest.ts";

/** For work whose hour differs by organization: often enough to meet each. */
const EVERY_QUARTER_HOUR = "every quarter of an hour";

/**
 * Core's own work that runs once a day for the whole installation, such as
 * deleting old notifications, or looks several times an hour whose turn it
 * is. It runs with no organization; whatever it
 * touches, it reaches under a setting of its own.
 */
export interface DailyJob {
  /** Unique, `core.<name>`; also the id of its BullMQ job scheduler. */
  name: string;
  /** When it runs: once a day in UTC, as `HH:MM`, or every quarter hour. */
  at: `${number}:${number}` | typeof EVERY_QUARTER_HOUR;
  run(): Promise<unknown>;
}

export interface DailyJobsOptions {
  /** A Valkey connection for BullMQ, with `maxRetriesPerRequest: null`. */
  connection: Redis;
  jobs: readonly DailyJob[];
  log: ModuleLogger;
  /** Prefixes BullMQ's keys. Defaults to `mediaapp`. */
  prefix?: string;
  /** Where failed runs are reported. Defaults to none. */
  errorReporter?: ErrorReporter;
}

export interface DailyJobs {
  /**
   * Schedules every job (safe on every start and on every instance: BullMQ
   * keeps one scheduler per name), removes schedulers of jobs no longer in
   * the list, and starts the worker. It waits for Valkey, so the API does not
   * await it before listening.
   */
  start(): Promise<void>;
  /** Stops the worker and lets a running job finish. */
  close(): Promise<void>;
}

const AT = /^([01][0-9]|2[0-3]):([0-5][0-9])$/;

/** A cron pattern for `HH:MM` every day, or for every quarter of an hour. */
function patternOf(at: string): string {
  if (at === EVERY_QUARTER_HOUR) return "*/15 * * * *";
  const match = AT.exec(at);
  if (!match) throw new Error(`a daily job runs at HH:MM in UTC, not "${at}"`);
  return `${Number(match[2])} ${Number(match[1])} * * *`;
}

/**
 * Runs core's daily jobs on their own BullMQ queue, `daily`. Each run is
 * one BullMQ job, tried again with a backoff when it fails, so a job must be
 * safe to repeat.
 */
export function createDailyJobs({
  connection,
  jobs,
  log,
  prefix = "mediaapp",
  errorReporter = noopErrorReporter,
}: DailyJobsOptions): DailyJobs {
  const byName = new Map(jobs.map((job) => [job.name, job]));
  if (byName.size !== jobs.length) {
    throw new Error("two daily jobs have the same name");
  }
  const patterns = new Map(jobs.map((job) => [job.name, patternOf(job.at)]));
  let queue: Queue | undefined;
  let worker: Worker | undefined;
  let closed = false;

  return {
    async start() {
      queue = new Queue("daily", { connection, prefix });
      for (const { name } of jobs) {
        await queue.upsertJobScheduler(
          name,
          { pattern: patterns.get(name) ?? "", tz: "UTC" },
          {
            name,
            opts: {
              attempts: 3,
              backoff: { type: "exponential", delay: 60_000 },
              removeOnComplete: { age: 7 * 86_400 },
              removeOnFail: { age: 30 * 86_400 },
            },
          },
        );
      }
      for (const scheduler of await queue.getJobSchedulers()) {
        if (!byName.has(scheduler.key)) {
          await queue.removeJobScheduler(scheduler.key);
        }
      }
      // Closed while Valkey was slow to answer: start nothing more.
      if (closed) return;
      worker = new Worker(
        "daily",
        async (job) => {
          const daily = byName.get(job.name);
          if (!daily) return;
          await daily.run();
        },
        { connection, prefix, concurrency: 1 },
      );
      const report = reportJobFailures(errorReporter, "daily");
      worker.on("failed", (job, error) => {
        log.error({ err: error, job: job?.name }, "daily job failed");
        report(job, error);
      });
      worker.on("error", (error) => {
        log.error({ err: error }, "daily job worker error");
        errorReporter.capture(error, {
          tags: { component: "worker", queue: "daily" },
        });
      });
    },
    async close() {
      closed = true;
      await worker?.close();
      await queue?.close();
    },
  };
}
