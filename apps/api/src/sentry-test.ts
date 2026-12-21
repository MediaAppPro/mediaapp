// Sends one test error to SENTRY_DSN through the real transport and prints
// Sentry's answer, then exits: 0 when Sentry accepted it, 1 otherwise.
//
//   bun apps/api/src/sentry-test.ts
//
// Reads only the SENTRY_ settings; no database or cache is needed.
import {
  readErrorReportingConfig,
  secretValuesOf,
  sendTestError,
} from "@mediaapp/core/host";
import { readRelease } from "./error-reporting.ts";

const result = await sendTestError(readErrorReportingConfig(process.env), {
  release: readRelease(),
  secrets: secretValuesOf(process.env),
});
const accepted =
  result.status !== undefined && result.status >= 200 && result.status < 300;
process.stdout.write(
  result.status === undefined
    ? `Sentry did not receive the test error: ${result.failure ?? "unknown"}\n`
    : `Sentry answered HTTP ${String(result.status)}: ${accepted ? "accepted" : "refused"}\n`,
  () => process.exit(accepted ? 0 : 1),
);
