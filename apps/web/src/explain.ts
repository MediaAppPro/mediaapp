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
  "error.email.address_unverified",
  "error.email.auth",
  "error.email.connect",
  "error.email.message",
  "error.email.not_configured",
  "error.email.rate_limited",
  "error.email.recipient",
  "error.email.sender",
  "error.email.timeout",
  "error.email.tls",
  "error.invitation.email_mismatch",
  "error.invitation.email_unverified",
  "error.invitation.invalid",
  "error.invitation.not_found",
  "error.invitation.sent_recently",
  "error.invitation.sign_in_required",
  "error.item.cycle",
  "error.item.episode_taken",
  "error.item.kind_archived",
  "error.item.kind_not_found",
  "error.item.kind_required",
  "error.item.kind_without_source",
  "error.item.not_found",
  "error.item.not_trashed",
  "error.item.numbering_not_allowed",
  "error.item.programme_archived",
  "error.item.programme_not_found",
  "error.item.source_not_found",
  "error.item.source_trashed",
  "error.item.trashed",
  "error.item.type_archived",
  "error.item.type_not_found",
  "error.module.disabled",
  "error.module.not_installed",
  "error.network.unreachable",
  "error.notification.channel_unknown",
  "error.notification.fixed",
  "error.notification.type_unknown",
  "error.organization.language_invalid",
  "error.organization.last_owner",
  "error.organization.member_not_found",
  "error.organization.not_member",
  "error.organization.owner_required",
  "error.organization.primary_owner",
  "error.organization.time_zone_invalid",
  "error.permission.denied",
  "error.programme.name_taken",
  "error.programme.not_found",
  "error.programme.numbering_clash",
  "error.request.origin_untrusted",
  "error.service.unavailable",
  "error.session.not_kept",
  "error.setup.completed",
  "error.setup.token_invalid",
  "error.team.archived",
  "error.team.member_exists",
  "error.team.member_not_found",
  "error.team.name_taken",
  "error.team.not_found",
  "error.team.too_many_members",
  "error.team.workspace_exists",
  "error.team.workspace_not_found",
  "error.workflow.assign_not_allowed",
  "error.workflow.cannot_open",
  "error.workflow.claim_not_allowed",
  "error.workflow.create_not_allowed",
  "error.workflow.exists",
  "error.workflow.incomplete",
  "error.workflow.move_not_allowed",
  "error.workflow.new_item_required",
  "error.workflow.no_person",
  "error.workflow.not_found",
  "error.workflow.not_holder",
  "error.workflow.not_in_team",
  "error.workflow.not_manager",
  "error.workflow.not_rejected",
  "error.workflow.step_failed",
  "error.workflow.step_not_failed",
  "error.workflow.step_not_declared",
  "error.workflow.not_running",
  "error.workflow.note_required",
  "error.workflow.outcome_unknown",
  "error.workflow.step_finished",
  "error.workflow.step_not_found",
  "error.workflow.step_taken",
  "error.workflow.type_off",
  "error.workspace.archived",
  "error.workspace.main_kept",
  "error.workspace.member_exists",
  "error.workspace.member_not_found",
  "error.workspace.name_taken",
  "error.workspace.not_found",
  "error.workspace.not_member",
  "error.workspace.only_workspace",
  "error.workspace.own_role",
  "error.workspace.role_not_allowed",
  "error.workspace.unavailable",
  "error.workspace_role.archived",
  "error.workspace_role.in_use",
  "error.workspace_role.name_taken",
  "error.workspace_role.not_found",
  "error.workspace_role.permission_unknown",
  "error.workspace_role.required",
];

export const GENERAL_ERROR = "app.error.general";

/**
 * What the browsers, and Vite for a page's styles, say when a part of the
 * app's own code did not arrive. There is no other sign of it than the text.
 */
const NOT_DOWNLOADED = [
  "Failed to fetch dynamically imported module", // Chrome
  "error loading dynamically imported module", // Firefox
  "Importing a module script failed", // Safari
  "Unable to preload CSS", // Vite
];

/** Whether a part of the app's code, such as a page's, did not arrive. */
export function notDownloaded(error: unknown): boolean {
  return (
    error instanceof Error &&
    NOT_DOWNLOADED.some((text) => error.message.startsWith(text))
  );
}

/** The sentence for a failed request. */
export function errorMessage(t: TFunction, error: unknown): string {
  if (!(error instanceof ApiError) || !EXPLAINED_ERRORS.includes(error.code)) {
    return t(GENERAL_ERROR);
  }
  const { retryAfter } = error.params;
  // The plain values a sentence may name, such as an episode number.
  const values = Object.fromEntries(
    Object.entries(error.params).filter(
      ([, value]) => typeof value === "number" || typeof value === "string",
    ),
  );
  return t(`app.${error.code}`, {
    ...values,
    // How long to wait, for a code that says so.
    count: typeof retryAfter === "number" ? retryAfter : 0,
  });
}

/** A field's own sentences for an issue: the message key per issue code. */
export type IssueRules = Partial<Record<ValidationIssue["code"], string>>;

/**
 * The sentence for a refused value. A field that has a rule of its own to
 * state, such as the shape of a short name, passes it in `rules`.
 */
export function issueMessage(
  t: TFunction,
  issue: ValidationIssue,
  rules: IssueRules = {},
): string {
  const own = rules[issue.code];
  if (own !== undefined) return t(own);
  switch (issue.code) {
    case "missing":
      return t("app.issue.missing");
    case "too_short":
      return t("app.issue.too_short", { count: issue.minimum ?? 0 });
    case "too_long":
      return t("app.issue.too_long", { count: issue.maximum ?? 0 });
    case "too_small":
      return t("app.issue.too_small", { minimum: issue.minimum ?? 0 });
    case "too_big":
      return t("app.issue.too_big", { maximum: issue.maximum ?? 0 });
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
 * empty is "missing", whatever rule it broke first, and so is one that asks
 * for at least one character and has none once its spaces are trimmed.
 */
export function checkForm(
  schema: NonNullable<RouteSchema["body"]>,
  values: unknown,
): { fields: Record<string, ValidationIssue> } | undefined {
  const fields: Record<string, ValidationIssue> = {};
  for (const issue of validationIssues("body", schema, values)) {
    if (issue.field in fields) continue;
    const empty =
      valueAt(values, issue.field) === "" ||
      (issue.code === "too_short" && issue.minimum === 1);
    fields[issue.field] = empty ? { ...issue, code: "missing" } : issue;
  }
  return Object.keys(fields).length > 0 ? { fields } : undefined;
}
