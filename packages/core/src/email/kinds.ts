import type { Database } from "../db/client.ts";
import { invitationEmail } from "../organizations/invitations.ts";
import { INVITATION_EMAIL } from "./invitation.ts";
import type { EmailKinds } from "./send.ts";

/** The kinds of email core sends, for the `core.email-send` job. */
export function coreEmailKinds(services: {
  db: Database;
  /** The app's address, which links in emails start with. */
  publicUrl: string;
}): EmailKinds {
  return { [INVITATION_EMAIL]: invitationEmail(services) };
}
