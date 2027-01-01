import { DrizzleQueryError } from "drizzle-orm/errors";

/**
 * A failed query's error quotes its values, which for notifications are
 * addresses and what people wrote. A failed job's error is logged, reported
 * and kept with the job, so only what names the fault is left: PostgreSQL's
 * code and constraint, or the code of a lost connection. `work` names what
 * failed.
 */
export function withoutValues(error: unknown, work: string): unknown {
  if (!(error instanceof DrizzleQueryError)) return error;
  const { code, constraint } = (error.cause ?? {}) as Record<string, unknown>;
  const fault = [code, constraint].filter((part) => typeof part === "string");
  return new Error(
    `a query of ${work} failed: ${fault.join(" ") || "unknown"}`,
  );
}
