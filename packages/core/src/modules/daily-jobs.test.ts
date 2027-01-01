// Core's daily jobs on their own BullMQ queue (#92).
import { randomBytes } from "node:crypto";
import { Queue } from "bullmq";
import { createQueueConnection } from "../cache.ts";
import { createDailyJobs } from "./daily-jobs.ts";
import type { RuntimeLogger } from "./runtime.ts";

const quietLog: RuntimeLogger = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
  child: () => quietLog,
};

async function eventually(check: () => boolean | Promise<boolean>) {
  const deadline = Date.now() + 5_000;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error("condition not reached");
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

describe("daily jobs", () => {
  let connection: ReturnType<typeof createQueueConnection>;
  let queue: Queue;
  const prefix = `test-${randomBytes(6).toString("hex")}`;

  beforeAll(() => {
    const cacheUrl = process.env["CACHE_URL"];
    if (!cacheUrl) throw new Error("CACHE_URL must be set");
    connection = createQueueConnection(cacheUrl);
    queue = new Queue("daily", { connection, prefix });
  });

  afterAll(async () => {
    await queue.obliterate({ force: true });
    await queue.close();
    connection.disconnect();
  });

  it("schedules each job once a day in UTC, runs it, and drops schedulers no longer listed", async () => {
    await queue.upsertJobScheduler("core.retired", { pattern: "0 1 * * *" });
    const runs: string[] = [];
    const daily = createDailyJobs({
      connection,
      prefix,
      log: quietLog,
      jobs: [
        {
          name: "core.sweep",
          at: "03:15",
          run: async () => {
            runs.push("core.sweep");
          },
        },
      ],
    });
    // Another instance starting the same jobs.
    const other = createDailyJobs({
      connection,
      prefix,
      log: quietLog,
      jobs: [
        {
          name: "core.sweep",
          at: "03:15",
          run: async () => {
            runs.push("core.sweep");
          },
        },
      ],
    });
    try {
      await daily.start();
      await other.start();
      const schedulers = await queue.getJobSchedulers();
      expect(schedulers.map(({ key }) => key)).toEqual(["core.sweep"]);
      expect(schedulers[0]).toMatchObject({ pattern: "15 3 * * *", tz: "UTC" });

      await queue.add("core.sweep", {});
      await eventually(() => runs.length === 1);
    } finally {
      await other.close();
      await daily.close();
    }
  });

  it("runs one that says so every quarter of an hour", async () => {
    const often = createDailyJobs({
      connection,
      prefix,
      log: quietLog,
      jobs: [
        {
          name: "core.often",
          at: "every quarter of an hour",
          run: async () => undefined,
        },
      ],
    });
    try {
      await often.start();
      expect(await queue.getJobSchedulers()).toMatchObject([
        { key: "core.often", pattern: "*/15 * * * *", tz: "UTC" },
      ]);
    } finally {
      await often.close();
    }
  });

  it("refuses a time that is not HH:MM", () => {
    expect(() =>
      createDailyJobs({
        connection,
        prefix,
        log: quietLog,
        jobs: [{ name: "core.bad", at: "25:00", run: async () => undefined }],
      }),
    ).toThrow("HH:MM");
  });
});
