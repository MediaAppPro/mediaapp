import {
  INVITATION_DAYS,
  INVITATION_EMAIL_INTERVAL,
  type InvitationDelivery,
  type Locale,
} from "@mediaapp/shared";
import { and, desc, eq, gt, isNull, ne, sql } from "drizzle-orm";
import { hashSecret, newSecret } from "../auth/secret.ts";
import {
  type Database,
  type Transaction,
  withActorContext,
  withOrgContext,
} from "../db/client.ts";
import {
  type EmailDeliveryStatus,
  ROLES,
  emailDelivery,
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
import { requireInvitableWorkspace } from "../workspaces/manage.ts";
import {
  type InvitedWorkspace,
  isInvitedWorkspaceOpen,
  joinOnAcceptance,
} from "../workspaces/workspaces.ts";
import { languageFor } from "./settings.ts";

/** How long an invitation can be accepted: declared once, in shared. */
export { INVITATION_DAYS };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface InvitationInput {
  orgId: string;
  email: string;
  role: Role;
  invitedBy: string;
  /** Optional: the person joins this workspace with this role. */
  workspace?: InvitedWorkspace | undefined;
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

/** The workspace and role an invitation row names, if any. */
function invitedWorkspace(row: {
  workspaceId: string | null;
  workspaceRoleId: string | null;
}): InvitedWorkspace | undefined {
  return row.workspaceId && row.workspaceRoleId
    ? { workspaceId: row.workspaceId, workspaceRoleId: row.workspaceRoleId }
    : undefined;
}

/**
 * The language of an invitation email: the recipient's profile language when
 * they already have an account and chose one, otherwise the organization's
 * default language.
 */
async function recipientLocale(
  tx: Transaction,
  orgId: string,
  address: string,
): Promise<Locale> {
  const [row] = await tx
    .select({ locale: user.locale })
    .from(user)
    .where(sql`lower(${user.email}) = ${address}`)
    .limit(1);
  return languageFor(tx, orgId, row?.locale);
}

/**
 * One at a time for an address in an organization: two requests at once
 * would both send an email, or clash on the one pending invitation. Taken
 * before the invitation's row is locked.
 */
async function lockAddress(
  tx: Transaction,
  orgId: string,
  address: string,
): Promise<void> {
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${`core.invitation:${orgId}:${address}`}, 0))`,
  );
}

/**
 * Refuses a second invitation email to `address` within
 * `INVITATION_EMAIL_INTERVAL`, whichever invitation the first belonged to:
 * one that was replaced or revoked since was sent all the same. An email
 * that failed does not count, so it can be tried again at once.
 */
async function requireNoRecentEmail(
  tx: Transaction,
  orgId: string,
  address: string,
): Promise<void> {
  const [recent] = await tx
    .select({ id: emailDelivery.id })
    .from(emailDelivery)
    .where(
      and(
        eq(emailDelivery.orgId, orgId),
        eq(emailDelivery.type, INVITATION_EMAIL),
        eq(emailDelivery.recipient, address),
        ne(emailDelivery.status, "failed"),
        gt(
          emailDelivery.createdAt,
          sql`now() - make_interval(secs => ${INVITATION_EMAIL_INTERVAL})`,
        ),
      ),
    )
    .limit(1);
  if (recent) throw new CoreError("error.invitation.sent_recently", 429);
}

/**
 * Revokes any pending invitation for `address` and creates a new one in `tx`,
 * which acts as `invitedBy`. A workspace it names must be one whose members
 * `invitedBy` may manage, open, with a role they may give there
 * (`requireInvitableWorkspace`). While the install sends email, also queues
 * the invitation email through the outbox and links its delivery record to
 * the invitation.
 */
async function inviteIn(
  tx: Transaction,
  {
    orgId,
    address,
    role,
    invitedBy,
    workspace,
  }: {
    orgId: string;
    address: string;
    role: Role;
    invitedBy: string;
    workspace: InvitedWorkspace | undefined;
  },
  emailing: InvitationEmailing | undefined,
): Promise<CreatedInvitation> {
  if (workspace) {
    await requireInvitableWorkspace(
      tx,
      orgId,
      invitedBy,
      workspace.workspaceId,
      workspace.workspaceRoleId,
    );
  }
  const secret = newSecret();
  // An address email cannot be sent to as it is keeps the link only.
  const emailed = emailing !== undefined && isPlainAddress(address);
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
  // A refusal undoes the update as well: the pending invitation stays.
  if (emailed) await requireNoRecentEmail(tx, orgId, address);
  const [created] = await tx
    .insert(invitation)
    .values({
      orgId,
      email: address,
      role,
      invitedBy,
      workspaceId: workspace?.workspaceId.toLowerCase() ?? null,
      workspaceRoleId: workspace?.workspaceRoleId.toLowerCase() ?? null,
      tokenHash: hashSecret(secret),
      expiresAt: sql`now() + make_interval(days => ${INVITATION_DAYS})`,
    })
    .returning({ id: invitation.id });
  if (!created) throw new Error("invitation insert returned no row");
  if (emailing && emailed) {
    const deliveryId = await queueEmail(tx, emailing.encryptionKey, {
      orgId,
      type: INVITATION_EMAIL,
      to: address,
      locale: await recipientLocale(tx, orgId, address),
      ref: created.id,
      secret,
    });
    await tx
      .update(invitation)
      .set({ emailDeliveryId: deliveryId })
      .where(eq(invitation.id, created.id));
  }
  return { id: created.id, link: invitationLink(orgId, secret), emailed };
}

/**
 * Creates an invitation, revoking any earlier pending one for the same email,
 * and returns its link to copy. While the install sends email, the same
 * transaction also queues the invitation email through the outbox; the job
 * sends it later, with no request waiting. Refuses with
 * `error.invitation.sent_recently` when one went to the address a moment ago.
 */
export async function createInvitation(
  db: Database,
  { orgId, email, role, invitedBy, workspace }: InvitationInput,
  emailing?: InvitationEmailing,
): Promise<CreatedInvitation> {
  const address = email.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+$/.test(address)) {
    throw new CoreError("error.invitation.email_invalid", 400);
  }
  if (!ROLES.includes(role)) {
    throw new CoreError("error.invitation.role_invalid", 400);
  }
  return withActorContext(db, orgId, { userId: invitedBy }, async (tx) => {
    await lockAddress(tx, orgId, address);
    return inviteIn(
      tx,
      { orgId, address, role, invitedBy, workspace },
      emailing,
    );
  });
}

export interface InvitationRenewal {
  orgId: string;
  invitationId: string;
  /** Who renews it: they become its inviter. */
  invitedBy: string;
  /** Their role: only an owner renews an invitation to be an owner. */
  callerRole: Role;
}

/**
 * Replaces a pending invitation with a new one for the same address, role
 * and workspace, as Resend and Copy link do (#104): the old link stops
 * working. A workspace it names is checked again for the renewer, as when
 * it was created; one that, or whose role, was archived since is left out,
 * as accepting would leave it out. With
 * `emailing` the new invitation is emailed; without, only its link is given.
 * Refuses with `error.invitation.not_found` when the invitation is unknown or
 * was accepted, replaced or revoked in the meantime, and with
 * `error.invitation.sent_recently` when an email went to the address a
 * moment ago.
 */
export async function renewInvitation(
  db: Database,
  { orgId, invitationId, invitedBy, callerRole }: InvitationRenewal,
  emailing?: InvitationEmailing,
): Promise<CreatedInvitation> {
  const notFound = () => new CoreError("error.invitation.not_found", 404);
  if (!UUID.test(invitationId)) throw notFound();
  return withActorContext(db, orgId, { userId: invitedBy }, async (tx) => {
    const [known] = await tx
      .select({ email: invitation.email })
      .from(invitation)
      .where(eq(invitation.id, invitationId));
    if (!known) throw notFound();
    await lockAddress(tx, orgId, known.email);
    const [row] = await tx
      .select({
        email: invitation.email,
        role: invitation.role,
        workspaceId: invitation.workspaceId,
        workspaceRoleId: invitation.workspaceRoleId,
      })
      .from(invitation)
      .where(
        and(
          eq(invitation.id, invitationId),
          isNull(invitation.acceptedAt),
          isNull(invitation.revokedAt),
        ),
      )
      .for("update");
    if (!row) throw notFound();
    if (row.role === "owner" && callerRole !== "owner") {
      throw new CoreError("error.permission.denied", 403);
    }
    const named = invitedWorkspace(row);
    const kept =
      named && (await isInvitedWorkspaceOpen(tx, orgId, named))
        ? named
        : undefined;
    return inviteIn(
      tx,
      {
        orgId,
        address: row.email,
        role: row.role,
        invitedBy,
        workspace: kept,
      },
      emailing,
    );
  });
}

export interface InvitationRevocation {
  orgId: string;
  invitationId: string;
  /** Their role: only an owner revokes an invitation to be an owner. */
  callerRole: Role;
}

/**
 * Withdraws a pending invitation: its link stops working, and an email still
 * queued for it is not sent. Refuses with `error.invitation.not_found` when
 * the invitation is unknown or was accepted, replaced or revoked already.
 */
export async function revokeInvitation(
  db: Database,
  { orgId, invitationId, callerRole }: InvitationRevocation,
): Promise<void> {
  const notFound = () => new CoreError("error.invitation.not_found", 404);
  if (!UUID.test(invitationId)) throw notFound();
  await withOrgContext(db, orgId, async (tx) => {
    const [row] = await tx
      .select({ role: invitation.role })
      .from(invitation)
      .where(
        and(
          eq(invitation.id, invitationId),
          isNull(invitation.acceptedAt),
          isNull(invitation.revokedAt),
        ),
      )
      .for("update");
    if (!row) throw notFound();
    if (row.role === "owner" && callerRole !== "owner") {
      throw new CoreError("error.permission.denied", 403);
    }
    await tx
      .update(invitation)
      .set({ revokedAt: sql`now()` })
      .where(eq(invitation.id, invitationId));
  });
}

/** The delivery state of an invitation, from its delivery record, if any. */
export function invitationDelivery(
  deliveryId: string | null,
  status: EmailDeliveryStatus | null,
): InvitationDelivery {
  if (deliveryId === null) return "none";
  // A record that cannot be read is not reported as sent.
  return status ?? "queued";
}

export interface PendingInvitation {
  id: string;
  email: string;
  role: Role;
  createdAt: Date;
  expiresAt: Date;
  delivery: InvitationDelivery;
}

/**
 * The organization's invitations that can still be accepted, newest first,
 * each with where its email stands. Never a token, a link or anything else
 * from the delivery record.
 */
export async function listInvitations(
  db: Database,
  orgId: string,
): Promise<PendingInvitation[]> {
  const rows = await withOrgContext(db, orgId, (tx) =>
    tx
      .select({
        id: invitation.id,
        email: invitation.email,
        role: invitation.role,
        createdAt: invitation.createdAt,
        expiresAt: invitation.expiresAt,
        deliveryId: invitation.emailDeliveryId,
        status: emailDelivery.status,
      })
      .from(invitation)
      .leftJoin(emailDelivery, eq(emailDelivery.id, invitation.emailDeliveryId))
      .where(
        and(
          eq(invitation.orgId, orgId),
          isNull(invitation.acceptedAt),
          isNull(invitation.revokedAt),
          gt(invitation.expiresAt, sql`now()`),
        ),
      )
      .orderBy(desc(invitation.createdAt)),
  );
  return rows.map(({ deliveryId, status, ...row }) => ({
    ...row,
    delivery: invitationDelivery(deliveryId, status),
  }));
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
 * the workspace the invitation names, with its role, while both are still
 * open; otherwise the organization's only workspace, as contributor, if it
 * has one open workspace, and none if it has several.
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
        invitedBy: invitation.invitedBy,
        workspaceId: invitation.workspaceId,
        workspaceRoleId: invitation.workspaceRoleId,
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
    if (joined.length > 0) {
      await joinOnAcceptance(
        tx,
        orgId,
        user.id,
        invitedWorkspace(row),
        row.invitedBy,
      );
    }
    return row.role;
  });
}
