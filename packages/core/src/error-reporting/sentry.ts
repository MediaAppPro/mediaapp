// The Sentry reporter for the API and the jobs (#140). Loaded only when
// SENTRY_DSN is set (see `load.ts`); nothing else in core imports it.
//
// What leaves the server depends on the SDK's defaults, so none of them is
// left to chance: every `dataCollection` key is set here (a test fails when
// the SDK resolves a key we did not set), the integration list is fixed, and
// every event goes through the scrubber from `shared`.
import { createScrubber } from "@mediaapp/shared";
import * as Sentry from "@sentry/node";
import type { ErrorReportingConfig } from "./config.ts";
import type { CaptureContext, ErrorReporter } from "./reporter.ts";

export interface SentryReporterOptions {
  dsn: string;
  /** `mediaapp@<version>`, from the root `package.json`. */
  release: string;
  /** Values that must never be sent; see `secretValuesOf`. */
  secrets: readonly string[];
  /** Replaces the network transport, for tests. */
  transport?: Sentry.NodeOptions["transport"];
}

/** The request headers that may be sent; the scrubber keeps the same list. */
const REQUEST_HEADERS = [
  "user-agent",
  "accept-language",
  "content-type",
  "content-length",
];

/**
 * Every category the SDK collects, each set explicitly. SENTRY_SEND_PII
 * decides only `userInfo` (IP address, email, name).
 */
export function dataCollectionFor(
  config: Pick<ErrorReportingConfig, "sendPii">,
): NonNullable<Sentry.NodeOptions["dataCollection"]> {
  return {
    userInfo: config.sendPii,
    cookies: false,
    httpHeaders: { request: { allow: REQUEST_HEADERS }, response: false },
    httpBodies: [],
    urlQueryParams: false,
    graphQL: { document: false, variables: false },
    genAI: { inputs: false, outputs: false },
    mcp: { inputs: false, outputs: false },
    databaseQueryData: false,
    queues: false,
    stackFrameVariables: false,
    frameContextLines: 5,
  };
}

/** The pino levels sent as logs: the API's own level, `info`, and above. */
export const LOG_LEVELS = ["info", "warn", "error", "fatal"] as const;

/**
 * The integrations, listed instead of taken from the defaults, so an upgrade
 * cannot add one. No breadcrumbs: Bun has no per-request scope for them (it
 * does not publish `http.server.request.start`), so one request's
 * breadcrumbs would reach another request's event. Fastify's own error
 * capture is off: the API's error handler reports each 5xx error once, with
 * that request's tags and trace.
 */
function integrationsFor(config: Pick<ErrorReportingConfig, "logs">) {
  return [
    Sentry.eventFiltersIntegration(),
    Sentry.functionToStringIntegration(),
    Sentry.linkedErrorsIntegration(),
    Sentry.dedupeIntegration(),
    Sentry.onUncaughtExceptionIntegration(),
    // Strict: the process still exits on an unhandled rejection, as it
    // does without a DSN.
    Sentry.onUnhandledRejectionIntegration({ mode: "strict" }),
    Sentry.contextLinesIntegration(),
    Sentry.nodeContextIntegration(),
    // For traces when SENTRY_TRACES_SAMPLE_RATE is above 0. No request
    // sessions: on Node.js they count every request and are sent past the
    // scrubber; Bun has no channel for them.
    Sentry.httpIntegration({ breadcrumbs: false, sessions: false }),
    Sentry.nativeNodeFetchIntegration({ breadcrumbs: false }),
    Sentry.fastifyIntegration({ shouldHandleError: () => false }),
    // pino's records as Sentry logs, only with SENTRY_LOGS. pino keeps
    // writing to stdout as before. No record becomes an issue: errors are
    // reported once, by the error handler and the job listeners.
    ...(config.logs
      ? [
          Sentry.pinoIntegration({
            log: { levels: [...LOG_LEVELS] },
            error: { levels: [] },
          }),
        ]
      : []),
  ];
}

/**
 * pino's `err` serializer keeps an error's own fields: a failed query's
 * `params` and `query`, the database driver's `detail`, a Valkey command's
 * `args`. A log record keeps only an error's type, message and stack, as an
 * event does.
 */
function withErrorBasics<T extends { attributes?: Record<string, unknown> }>(
  log: T,
): T {
  if (!log.attributes) return log;
  const attributes = Object.fromEntries(
    Object.entries(log.attributes).map(([key, value]) => {
      if (
        typeof value !== "object" ||
        value === null ||
        typeof (value as { message?: unknown }).message !== "string" ||
        typeof (value as { stack?: unknown }).stack !== "string"
      ) {
        return [key, value];
      }
      const { type, message, stack } = value as Record<string, unknown>;
      return [key, { type, message, stack }];
    }),
  );
  return { ...log, attributes };
}

export function createSentryReporter(
  config: ErrorReportingConfig,
  options: SentryReporterOptions,
): ErrorReporter {
  const scrubber = createScrubber({
    secrets: options.secrets,
    sendPii: config.sendPii,
  });
  Sentry.init({
    dsn: options.dsn,
    environment: config.environment,
    release: options.release,
    dataCollection: dataCollectionFor(config),
    defaultIntegrations: false,
    integrations: integrationsFor(config),
    maxBreadcrumbs: 0,
    // No counts of dropped events: they are sent past the scrubber.
    sendClientReports: false,
    // 0 leaves tracing off; the trace headers are still read and sent on.
    ...(config.tracesSampleRate > 0
      ? { tracesSampleRate: config.tracesSampleRate }
      : {}),
    // The API's own outgoing requests go to other services (mail, storage,
    // providers): they get no `sentry-trace` or `baggage` header.
    tracePropagationTargets: [],
    // Instrumentation comes from the libraries' own diagnostics channels,
    // so no load hook is needed, on Bun or Node.js.
    enableRuntimeChannelInjection: false,
    // Sentry registers no global OpenTelemetry tracer provider.
    enableOpenTelemetrySetup: false,
    beforeSend: (event) => scrubber.event(event),
    // Spans are streamed (v11's default), so they pass here, not through
    // `beforeSendTransaction`.
    beforeSendSpan: (span) => scrubber.log(span),
    beforeBreadcrumb: (breadcrumb) => scrubber.breadcrumb(breadcrumb),
    // The SDK has no switch for logs: whatever calls `Sentry.logger` is
    // sent. SENTRY_LOGS decides here too, not only by adding pino's
    // integration.
    beforeSendLog: (log) =>
      config.logs ? scrubber.log(withErrorBasics(log)) : null,
    ...(options.transport ? { transport: options.transport } : {}),
  });

  function captureIn(error: unknown, context: CaptureContext): void {
    Sentry.withScope((scope) => {
      if (context.tags) scope.setTags(context.tags);
      const { request } = context;
      if (request) {
        scope.addEventProcessor((event) => ({
          ...event,
          request: { method: request.method, url: request.url },
        }));
      }
      Sentry.captureException(error);
    });
  }

  return {
    capture(error, context = {}) {
      try {
        const { sentryTrace, baggage } = context.trace ?? {};
        if (sentryTrace) {
          Sentry.continueTrace({ sentryTrace, baggage }, () =>
            captureIn(error, context),
          );
        } else {
          Sentry.startNewTrace(() => captureIn(error, context));
        }
      } catch {
        // Reporting never breaks the request or the job it reports on.
      }
    },
    redact: (value) => scrubber.addSecret(value),
    flush: (timeoutMs) => Sentry.flush(timeoutMs),
  };
}

/** What Sentry answered to the test error. */
export interface TestErrorResult {
  /** The HTTP status, when Sentry answered. */
  status?: number;
  /** Why nothing was sent or no answer came, otherwise. */
  failure?: string;
}

/**
 * Sends one test error through the real transport and returns Sentry's
 * answer. For the owner of an install to check SENTRY_DSN; see
 * `apps/api/src/sentry-test.ts`.
 */
export async function sendTestError(
  config: ErrorReportingConfig,
  options: Omit<SentryReporterOptions, "transport">,
): Promise<TestErrorResult> {
  const result: TestErrorResult = {};
  const reporter = createSentryReporter(config, {
    ...options,
    transport: (transportOptions) => {
      const transport = Sentry.makeNodeTransport(transportOptions);
      return {
        ...transport,
        send: async (envelope) => {
          const isEvent = envelope[1].some(([item]) => item.type === "event");
          try {
            const response = await transport.send(envelope);
            if (isEvent) {
              if (response.statusCode === undefined) {
                result.failure = "not sent: Sentry asked to wait (rate limit)";
              } else {
                result.status = response.statusCode;
              }
            }
            return response;
          } catch (error) {
            if (isEvent) result.failure = String(error);
            throw error;
          }
        },
      };
    },
  });
  const error = new Error("MediaApp test error: SENTRY_DSN works");
  error.name = "MediaAppTestError";
  reporter.capture(error, { tags: { component: "sentry-test" } });
  const flushed = await reporter.flush(15_000);
  if (result.status === undefined && result.failure === undefined) {
    result.failure = flushed ? "nothing was sent" : "no answer within 15 s";
  }
  return result;
}
