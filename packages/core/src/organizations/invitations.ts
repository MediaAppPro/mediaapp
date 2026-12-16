import { INVITATION_DAYS, LOCALES, type Locale } from "@mediaapp/shared";
import { and, eq, gt, isNull, sql } from "drizzle-orm";
import { hashSecret, newSecret } from "../auth/secret.ts";
import {
  type Database,
  type Transaction,
  withOrgContext,
} from "../db/client.ts";
import {
  ROLES,
  invitation,
  membership,
  organization,
  type Role,
  user,
} from "../db/schema.ts";
import { isPlainAddress } from "../email/config.ts";
import {
  INVITATION_EMAIL,
  renderInvitationEmail,
} from "../email/invitation.ts";
import { EmailCancelled, type EmailKind, queueEmail } from "../email/send.ts";
import { CoreError } from "../errors.ts";
import { joinOnlyWorkspace } from "../workspaces/workspaces.ts";

/** How long an invitation can be accepted: declared once, in shared. */
export { INVITATION_DAYS };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface InvitationInput {
  orgId: string;
  email: string;
  role: Role;
  invitedBy: string;
}

/** Present while the install sends email: the invitation is also emailed. */
export interface InvitationEmailing {
  /** The key from `ENCRYPTION_KEY`, to seal the token in the queued job. */
  encryptionKey: Buffer;
}

export interface CreatedInvitation {
  id: string;
  /**
   * The link to copy. This is the only time the secret leaves the server,
   * apart from the email, which is sent by a job.
   */
  link: string;
  /** Whether the invitation email was queued as well. */
  emailed: boolean;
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
 * The language of an invitation email: the recipient's profile language when
 * they already have an account and chose one. Anyone else gets English; the
 * organization's default language, a setting #105 adds, is the one meant for
 * them.
 */
async function recipientLocale(
  tx: Transaction,
  address: string,
): Promise<Locale> {
  const [row] = await tx
    .select({ locale: user.locale })
    .from(user)
    .where(sql`lower(${user.email}) = ${address}`)
    .limit(1);
  return LOCALES.find((locale) => locale === row?.locale) ?? "en";
}

/**
 * Creates an invitation, revoking any earlier pending one for the same email,
 * and returns its link to copy. While the install sends email, the same
 * transaction also queues the invitation email through the outbox; the job
 * sends it later, with no request waiting.
 */
export async function createInvitation(
  db: Database,
  { orgId, email, role, invitedBy }: InvitationInput,
  emailing?: InvitationEmailing,
): Promise<CreatedInvitation> {
  const address = email.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+$/.test(address)) {
    throw new CoreError("error.invitation.email_invalid", 400);
  }
  if (!ROLES.includes(role)) {
    throw new CoreError("error.invitation.role_invalid", 400);
  }
  const secret = newSecret();
  const { id, emailed } = await withOrgContext(db, orgId, async (tx) => {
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
    // An address email cannot be sent to as it is keeps the link only.
    const emailed = emailing !== undefined && isPlainAddress(address);
    if (emailing && emailed) {
      await queueEmail(tx, emailing.encryptionKey, {
        orgId,
        type: INVITATION_EMAIL,
        to: address,
        locale: await recipientLocale(tx, address),
        ref: created.id,
        secret,
      });
    }
    return { id: created.id, emailed };
  });
  return { id, link: invitationLink(orgId, secret), emailed };
}

const DAY_MS = 86_400_000;

/**
 * The invitation email, for the `core.email-send` job. When the job runs it
 * reads the invitation again, and sends nothing for one that was accepted,
 * revoked, replaced or has expired since it was queued: the delivery is
 * recorded as failed with `error.invitation.invalid`.
 */
export function invitationEmail(services: {
  db: Database;
  /** The app's address, such as `https://media.example.com`. */
  publicUrl: string;
}): EmailKind {
  return {
    async render({ orgId, locale, ref, secret }) {
      if (ref === undefined || secret === undefined || !UUID.test(ref)) {
        throw new EmailCancelled("error.invitation.invalid");
      }
      const [row] = await withOrgContext(services.db, orgId, (tx) =>
        tx
          .select({
            organizationName: organization.name,
            expiresAt: invitation.expiresAt,
          })
          .from(invitation)
          .innerJoin(organization, eq(organization.orgId, invitation.orgId))
          .where(
            and(
              eq(invitation.id, ref),
              eq(invitation.tokenHash, hashSecret(secret)),
              isNull(invitation.acceptedAt),
              isNull(invitation.revokedAt),
              gt(invitation.expiresAt, sql`now()`),
            ),
          ),
      );
      if (!row) throw new EmailCancelled("error.invitation.invalid");
      const left = row.expiresAt.getTime() - Date.now();
      return renderInvitationEmail(locale, {
        organizationName: row.organizationName,
        link: new URL(invitationLink(orgId, secret), services.publicUrl).href,
        days: Math.max(1, Math.ceil(left / DAY_MS)),
      });
    },
  };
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
