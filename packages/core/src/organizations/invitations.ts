import { INVITATION_DAYS } from "@mediaapp/shared";
import { and, eq, gt, isNull, sql } from "drizzle-orm";
import { hashSecret, newSecret } from "../auth/secret.ts";
import { type Database, withOrgContext } from "../db/client.ts";
import {
  ROLES,
  invitation,
  membership,
  organization,
  type Role,
} from "../db/schema.ts";
import { CoreError } from "../errors.ts";
import { joinOnlyWorkspace } from "../workspaces/workspaces.ts";

/** How long an invitation can be accepted: declared once, in shared. */
export { INVITATION_DAYS };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Sends an invitation link by email. Absent while no sender is configured. */
export type InvitationSender = (to: string, link: string) => Promise<void>;

export interface InvitationInput {
  orgId: string;
  email: string;
  role: Role;
  invitedBy: string;
}

export interface CreatedInvitation {
  id: string;
  /**
   * The link to copy, present only when no email sender is configured. This
   * is the only time the secret leaves the server.
   */
  link?: string;
}

/**
 * The path of an invitation link. The frontend adds its own origin. Both
 * values are in the fragment, which a browser never sends to a server, so
 * the token stays out of every access log.
 */
export function invitationLink(orgId: string, secret: string): string {
  return `/invite#org=${orgId}&token=${secret}`;
}

const invalid = () => new CoreError("error.invitation.invalid", 400);

/**
 * Creates an invitation, revoking any earlier pending one for the same email.
 * With a sender the link is emailed after the transaction; without one it is
 * returned for the admin to copy.
 */
export async function createInvitation(
  db: Database,
  { orgId, email, role, invitedBy }: InvitationInput,
  send?: InvitationSender,
): Promise<CreatedInvitation> {
  const address = email.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+$/.test(address)) {
    throw new CoreError("error.invitation.email_invalid", 400);
  }
  if (!ROLES.includes(role)) {
    throw new CoreError("error.invitation.role_invalid", 400);
  }
  const secret = newSecret();
  const id = await withOrgContext(db, orgId, async (tx) => {
    await tx
      .update(invitation)
      .set({ revokedAt: sql`now()` })
      .where(
        and(
          eq(invitation.orgId, orgId),
          eq(invitation.email, address),
          isNull(invitation.acceptedAt),
          isNull(invitation.revokedAt),
        ),
      );
    const [created] = await tx
      .insert(invitation)
      .values({
        orgId,
        email: address,
        role,
        invitedBy,
        tokenHash: hashSecret(secret),
        expiresAt: sql`now() + make_interval(days => ${INVITATION_DAYS})`,
      })
      .returning({ id: invitation.id });
    if (!created) throw new Error("invitation insert returned no row");
    return created.id;
  });

  const link = invitationLink(orgId, secret);
  if (send) {
    await send(address, link);
    return { id };
  }
  return { id, link };
}

export interface InvitationPreview {
  email: string;
  role: Role;
  organizationName: string;
}

/** What a pending invitation offers, for the page the link opens. */
export async function previewInvitation(
  db: Database,
  orgId: string,
  secret: string,
): Promise<InvitationPreview> {
  if (!UUID.test(orgId)) throw invalid();
  const [row] = await withOrgContext(db, orgId, (tx) =>
    tx
      .select({
        email: invitation.email,
        role: invitation.role,
        organizationName: organization.name,
      })
      .from(invitation)
      .innerJoin(organization, eq(organization.orgId, invitation.orgId))
      .where(
        and(
          eq(invitation.tokenHash, hashSecret(secret)),
          isNull(invitation.acceptedAt),
          isNull(invitation.revokedAt),
          gt(invitation.expiresAt, sql`now()`),
        ),
      ),
  );
  if (!row) throw invalid();
  return row;
}

export interface AcceptingUser {
  id: string;
  email: string;
  emailVerified: boolean;
}

/**
 * Accepts an invitation for a signed-in user whose verified email matches.
 * The row is locked and marked accepted in the transaction that creates the
 * membership, so a token works once even under concurrency. A mismatch
 * leaves the invitation usable for the right person. A new member joins
 * the organization's only workspace, if it has one open workspace.
 */
export async function acceptInvitation(
  db: Database,
  orgId: string,
  secret: string,
  user: AcceptingUser,
): Promise<Role> {
  if (!UUID.test(orgId)) throw invalid();
  return withOrgContext(db, orgId, async (tx) => {
    const [row] = await tx
      .select({
        id: invitation.id,
        email: invitation.email,
        role: invitation.role,
      })
      .from(invitation)
      .where(
        and(
          eq(invitation.tokenHash, hashSecret(secret)),
          isNull(invitation.acceptedAt),
          isNull(invitation.revokedAt),
          gt(invitation.expiresAt, sql`now()`),
        ),
      )
      .for("update");
    if (!row) throw invalid();
    if (!user.emailVerified) {
      throw new CoreError("error.invitation.email_unverified", 403);
    }
    if (user.email.toLowerCase() !== row.email) {
      throw new CoreError("error.invitation.email_mismatch", 403);
    }
    await tx
      .update(invitation)
      .set({ acceptedAt: sql`now()` })
      .where(eq(invitation.id, row.id));
    const joined = await tx
      .insert(membership)
      .values({ orgId, userId: user.id, role: row.role })
      .onConflictDoNothing()
      .returning({ userId: membership.userId });
    if (joined.length > 0) await joinOnlyWorkspace(tx, orgId, user.id);
    return row.role;
  });
}
