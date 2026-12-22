// Child process for `sentry-logs.test.ts`. `Sentry.init` changes the
// process for good, so it runs here, never in the test runner's process.
// Starts the reporter with a fake transport and SENTRY_LOGS from the first
// argument, logs through the API's own Fastify logger (pino), and prints
// every envelope item the SDK sent as JSON.
import {
  loadErrorReporter,
  readErrorReportingConfig,
} from "@mediaapp/core/host";
import { DrizzleQueryError } from "drizzle-orm/errors";
import { buildApp } from "../app.ts";

const logs = process.argv[2] === "logs";
const items: { type: string; payload: unknown }[] = [];
const reporter = await loadErrorReporter(
  readErrorReportingConfig({
    SENTRY_DSN: "https://public@o1.ingest.sentry.io/1",
    SENTRY_ENVIRONMENT: "probe",
    SENTRY_LOGS: String(logs),
  }),
  {
    release: "mediaapp@0.0.0-probe",
    secrets: ["probe-database-password-71c2"],
    transport: () => ({
      send: (envelope) => {
        for (const [header, payload] of envelope[1]) {
          items.push({ type: String(header.type), payload });
        }
        return Promise.resolve({});
      },
      flush: () => Promise.resolve(true),
    }),
  },
);

// pino writes nowhere: only what reaches Sentry is read.
const app = buildApp(
  { logger: { level: "debug", stream: { write: () => undefined } } },
  [],
  undefined,
  { reporter },
);
app.get("/logs", (request) => {
  request.log.debug("probe debug record");
  request.log.info(
    { database: "postgres://app:probe-database-password-71c2@db/app" },
    "probe info record",
  );
  request.log.warn("password: probe-prose-password");
  request.log.error({ err: new Error("probe error record") }, "probe failed");
  // A failed query, as Fastify's error handler logs it: its bound values
  // and the driver's details must not leave.
  const cause = Object.assign(new Error("duplicate key"), {
    detail: "Key (token)=(probe-detail-value) already exists.",
  });
  request.log.error(
    new DrizzleQueryError(
      'insert into "auth"."session" ("token") values ($1)',
      ["probe-param-value"],
      cause,
    ),
    "query failed",
  );
  return { ok: true };
});
await app.inject({
  url: "/logs?token=probe-query-token",
  remoteAddress: "203.0.113.7",
});
await app.close();
await reporter.flush(5_000);

process.stdout.write(JSON.stringify({ items }), () => process.exit(0));
