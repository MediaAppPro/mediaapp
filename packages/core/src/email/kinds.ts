import type { Database } from "../db/client.ts";
import type { ModuleRegistry } from "../modules/registry.ts";
import { notificationEmail } from "../notifications/email.ts";
import { notificationSummaryEmail } from "../notifications/summaries.ts";
import { invitationEmail } from "../organizations/invitations.ts";
import { INVITATION_EMAIL } from "./invitation.ts";
import { NOTIFICATION_EMAIL } from "./notification.ts";
import { NOTIFICATION_SUMMARY_EMAIL } from "./notification-summary.ts";
import type { EmailKinds } from "./send.ts";

/** The kinds of email core sends, for the `core.email-send` job. */
export function coreEmailKinds(services: {
  db: Database;
  /** The app's address, which links in emails start with. */
  publicUrl: string;
  /** The installed modules, which say what their notifications say. */
  registry: ModuleRegistry;
}): EmailKinds {
  return {
    [INVITATION_EMAIL]: invitationEmail(services),
    [NOTIFICATION_EMAIL]: notificationEmail(services),
    [NOTIFICATION_SUMMARY_EMAIL]: notificationSummaryEmail(services),
  };
}
