// Turns what the server and the schemas answer with (codes and parameters)
// into sentences in the language shown.
import {
  type RouteSchema,
  type ValidationIssue,
  validationIssues,
} from "@mediaapp/shared";
import type { TFunction } from "i18next";
import { ApiError } from "./api.ts";

/**
 * The error codes the app has its own sentence for, under `app.<code>`.
 * Every other code gets the general sentence.
 */
export const EXPLAINED_ERRORS: readonly string[] = [
  "error.auth.invalid_credentials",
  "error.auth.rate_limited",
  "error.auth.unauthenticated",
  "error.network.unreachable",
  "error.organization.not_member",
  "error.request.origin_untrusted",
  "error.service.unavailable",
  "error.session.not_kept",
];

export const GENERAL_ERROR = "app.error.general";

/** The sentence for a failed request. */
export function errorMessage(t: TFunction, error: unknown): string {
  if (!(error instanceof ApiError) || !EXPLAINED_ERRORS.includes(error.code)) {
    return t(GENERAL_ERROR);
  }
  const { retryAfter } = error.params;
  return t(`app.${error.code}`, {
    // How long to wait, for a code that says so.
    count: typeof retryAfter === "number" ? retryAfter : 0,
  });
}

/** The sentence for a refused value. */
export function issueMessage(t: TFunction, issue: ValidationIssue): string {
  switch (issue.code) {
    case "missing":
      return t("app.issue.missing");
    case "too_short":
      return t("app.issue.too_short", { count: issue.minimum ?? 0 });
    case "too_long":
      return t("app.issue.too_long", { count: issue.maximum ?? 0 });
    case "invalid_format":
      return t(
        issue.format === "email" ? "app.issue.email" : "app.issue.invalid",
      );
    default:
      return t("app.issue.invalid");
  }
}

function valueAt(data: unknown, path: string): unknown {
  let current = data;
  for (const key of path.split(".")) {
    if (current === null || typeof current !== "object") return undefined;
    current = (current as Record<string, unknown>)[key];
  }
  return current;
}

/**
 * Checks a form's values against the schema of the request they become. The
 * answer is the shape TanStack Form takes field errors in: the first issue
 * of each field, or nothing when the values are accepted. A field left
 * empty is "missing", whatever rule it broke first.
 */
export function checkForm(
  schema: NonNullable<RouteSchema["body"]>,
  values: unknown,
): { fields: Record<string, ValidationIssue> } | undefined {
  const fields: Record<string, ValidationIssue> = {};
  for (const issue of validationIssues("body", schema, values)) {
    if (issue.field in fields) continue;
    const empty = valueAt(values, issue.field) === "";
    fields[issue.field] = empty ? { ...issue, code: "missing" } : issue;
  }
  return Object.keys(fields).length > 0 ? { fields } : undefined;
}
