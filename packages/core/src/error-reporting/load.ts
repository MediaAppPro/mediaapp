import type { ErrorReportingConfig } from "./config.ts";
import { type ErrorReporter, noopErrorReporter } from "./reporter.ts";
import type { SentryReporterOptions, TestErrorResult } from "./sentry.ts";

/**
 * The reporter for the API and the jobs. Without `SENTRY_DSN` it is the
 * no-op one and the Sentry SDK is never loaded: no module is read, no hook
 * or channel is registered, nothing runs. With a DSN the SDK is loaded here,
 * so call this before the Fastify instance is created.
 */
export async function loadErrorReporter(
  config: ErrorReportingConfig,
  options: Omit<SentryReporterOptions, "dsn">,
): Promise<ErrorReporter> {
  if (!config.dsn) return noopErrorReporter;
  const { createSentryReporter } = await import("./sentry.ts");
  return createSentryReporter(config, { ...options, dsn: config.dsn });
}

/**
 * Sends one test error to `SENTRY_DSN` through the real transport and
 * returns Sentry's answer. Loads the SDK only when a DSN is set.
 */
export async function sendTestError(
  config: ErrorReportingConfig,
  options: Omit<SentryReporterOptions, "dsn" | "transport">,
): Promise<TestErrorResult> {
  if (!config.dsn) return { failure: "SENTRY_DSN is not set" };
  const sentry = await import("./sentry.ts");
  return sentry.sendTestError(config, { ...options, dsn: config.dsn });
}
