// Child process for `sentry.test.ts`. `Sentry.init` changes the process for
// good (global client, channel subscriptions), so it runs here, never in the
// test runner's process. Starts the reporter with a fake transport, reports
// one error, and prints what the SDK resolved and sent as JSON.
import * as Sentry from "@sentry/node";
import { readErrorReportingConfig } from "./config.ts";
import { loadErrorReporter } from "./load.ts";
import { dataCollectionFor } from "./sentry.ts";

const sent: unknown[] = [];
// Every envelope as the transport receives it: its header and its items.
const envelopes: {
  header: unknown;
  items: { header: unknown; payload: unknown }[];
}[] = [];
const config = readErrorReportingConfig({
  SENTRY_DSN: "https://public@o1.ingest.sentry.io/1",
  SENTRY_ENVIRONMENT: "probe",
  // So that a span and a log record are sent too.
  SENTRY_TRACES_SAMPLE_RATE: "1",
  SENTRY_LOGS: "true",
});
const reporter = await loadErrorReporter(config, {
  release: "mediaapp@0.0.0-probe",
  secrets: ["probe-database-password-71c2"],
  transport: () => ({
    send: (envelope) => {
      envelopes.push({
        header: envelope[0],
        items: envelope[1].map(([header, payload]) => ({ header, payload })),
      });
      for (const [header, payload] of envelope[1]) {
        if (header.type === "event") sent.push(payload);
      }
      return Promise.resolve({});
    },
    flush: () => Promise.resolve(true),
  }),
});

const traceId = "5f1d2c3b4a5968778695a4b3c2d1e0f9";
function failingStep(): never {
  throw new Error(
    "connect failed for postgres://app:probe-database-password-71c2@db/app; the token expired",
  );
}
try {
  failingStep();
} catch (error) {
  reporter.capture(error, {
    tags: { user_id: "user-1", org_id: "org-1", request_id: "req-1" },
    trace: { sentryTrace: `${traceId}-1a2b3c4d5e6f7081-0` },
    request: { method: "POST", url: "/api/items/:id" },
  });
}
// One span and one log record, each in a trace of its own.
Sentry.startNewTrace(() =>
  Sentry.startSpan({ name: "probe.span" }, () => undefined),
);
Sentry.startNewTrace(() => Sentry.logger.info("probe log"));
await reporter.flush(5_000);

const client = Sentry.getClient();
process.stdout.write(
  JSON.stringify({
    resolved: client?.getDataCollectionOptions(),
    ours: dataCollectionFor(config),
    integrations: client?.getOptions().integrations.map((i) => i.name),
    traceId,
    events: sent,
    envelopes,
  }),
);
