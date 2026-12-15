// The install's outgoing email, for an organization's owners (#104): its
// status, and a test email to their own address. Email is configured in the
// server's environment, so nothing here changes it.
import { type EmailStatus, type Role, emailRoutes } from "@mediaapp/shared";
import type { Api } from "./api.ts";

/** Only owners see the email status; the server checks it too. */
export function isOwner(role: Role): boolean {
  return role === "owner";
}

/** Whether the install can send email, and if not, why. */
export async function getEmailStatus(api: Api): Promise<EmailStatus> {
  const { status } = await api(emailRoutes.getEmailStatus);
  return status;
}

/** Sends the test email to the signed-in owner's own address. */
export async function sendTestEmail(api: Api): Promise<void> {
  await api(emailRoutes.sendTestEmail);
}
