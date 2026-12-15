// The install's outgoing email, as an organization's owners see it (#104):
// whether it is set up, and a test email to their own address. Email is
// configured in the environment, so nothing here changes it, and no value
// from the configuration ever travels in these responses.
import * as z from "zod";
import { defineRoutes } from "./routes.ts";

/**
 * `configured`: both variables are set and valid. `not_configured`: neither
 * is set. `invalid`: a value is wrong, so email is off; the server log says
 * which variable and why.
 */
export const EMAIL_STATUSES = [
  "configured",
  "not_configured",
  "invalid",
] as const;
export type EmailStatus = (typeof EMAIL_STATUSES)[number];
export const emailStatus = z.enum(EMAIL_STATUSES);

/**
 * Where a send failed, in the order a send goes through them. A failed test
 * email answers with `error.email.<step>` and the step in its parameters.
 */
export const EMAIL_STEPS = [
  "connect",
  "tls",
  "auth",
  "sender",
  "recipient",
  "message",
] as const;
export type EmailStep = (typeof EMAIL_STEPS)[number];

/** How long the test email may take before it is given up, in seconds. */
export const TEST_EMAIL_TIMEOUT_SECONDS = 15;

/** How long an owner waits between two test emails, in seconds. */
export const TEST_EMAIL_COOLDOWN_SECONDS = 30;

export const emailRoutes = defineRoutes({
  // Owners only. The answer is the status and nothing else.
  getEmailStatus: {
    method: "GET",
    url: "/api/organizations/current/email",
    schema: {
      response: { 200: z.object({ status: emailStatus }) },
    },
  },

  // Owners only. Sends to the caller's own address, so it takes no body.
  // A failure answers with a code: `error.email.not_configured`,
  // `error.email.address_unverified`, `error.email.rate_limited` (with
  // `retryAfter`), `error.email.timeout`, or `error.email.<step>` (with
  // `step` and, when the server sent one, its `replyCode`).
  sendTestEmail: {
    method: "POST",
    url: "/api/organizations/current/email/test",
    schema: {
      response: { 200: z.object({ sent: z.literal(true) }) },
    },
  },
});
