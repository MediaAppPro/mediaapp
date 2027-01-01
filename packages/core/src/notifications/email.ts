// Notifications by email (#202). The delivery job queues one for each person
// the email channel reaches, in the transaction that fills the inbox; the
// `core.email-send` job renders and sends it.
import { createHash } from "node:crypto";
import { LOCALES, ORGANIZATION_PARAM } from "@mediaapp/shared";
import { type SQL, and, eq, sql } from "drizzle-orm";
import type { Database, Transaction } from "../db/client.ts";
import { membership, organization } from "../db/schema.ts";
import { isPlainAddress } from "../email/config.ts";
import {
  NOTIFICATION_EMAIL,
  renderNotificationEmail,
} from "../email/notification.ts";
import {
  EmailCancelled,
  type EmailKind,
  type EmailToQueue,
  queueEmails,
} from "../email/send.ts";
import type { ModuleRegistry } from "../modules/registry.ts";
import { languageFor } from "../organizations/settings.ts";
import { workspaceLabels } from "../workspaces/access.ts";
import type { NotificationDelivery } from "./delivery.ts";
import { asRecipient, shownModules } from "./inbox.ts";
import { type NotificationToRender, renderNotification } from "./render.ts";

/** The page of a person's own notification settings in the web app. */
const SETTINGS_PATH = "/account/notifications";

/**
 * What a queued email is about, and for whom. It travels sealed, so what it
 * says is in neither the queue nor the delivery record.
 */
interface QueuedNotification extends Omit<NotificationToRender, "workspace"> {
  userId: string;
  workspaceId: string | null;
}

/**
 * The email's id: the same each time one source is delivered to one person,
 * so a delivery that runs again finds it queued. A UUID of version 8, made
 * from a hash.
 */
function emailIdOf(sourceId: string, userId: string): string {
  const bytes = createHash("sha256")
    .update(`${NOTIFICATION_EMAIL}\0${sourceId}\0${userId}`)
    .digest()
    .subarray(0, 16);
  bytes.writeUInt8((bytes.readUInt8(6) & 0x0f) | 0x80, 6);
  bytes.writeUInt8((bytes.readUInt8(8) & 0x3f) | 0x80, 8);
  return bytes
    .toString("hex")
    .replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, "$1-$2-$3-$4-$5");
}

/**
 * Queues, in `tx`, an email for each member that `reached` (a condition on
 * `core.membership m`) selects, in their own language or else the
 * organization's. Nothing is queued for someone who has one for this source
 * already.
 */
export async function queueNotificationEmails(
  tx: Transaction,
  encryptionKey: Buffer,
  orgId: string,
  delivery: NotificationDelivery,
  reached: SQL,
): Promise<void> {
  const { rows } = await tx.execute<{
    id: string;
    email: string;
    locale: string | null;
  }>(sql`
    select u.id::text as id, u.email, u.locale
      from core.membership m
      join auth.user u on u.id = m.user_id
     where ${reached}
     -- Two runs at once then wait for each other rather than deadlock.
     order by m.user_id`);
  // One address that email cannot be sent to must not hold up the others.
  const people = rows.filter(({ email }) => isPlainAddress(email));
  if (people.length === 0) return;
  const fallback = await languageFor(tx, orgId, null);
  const { sourceId, type, moduleId, actorId, params, target } = delivery;
  await queueEmails(
    tx,
    encryptionKey,
    people.map(({ id: userId, email, locale }): EmailToQueue => {
      const about: QueuedNotification = {
        userId,
        type,
        moduleId,
        actorId,
        params: params as NotificationToRender["params"],
        target: target as NotificationToRender["target"],
        workspaceId: delivery.workspaceId ?? null,
      };
      return {
        id: emailIdOf(sourceId, userId),
        orgId,
        type: NOTIFICATION_EMAIL,
        to: email,
        locale: LOCALES.find((own) => own === locale) ?? fallback,
        secret: JSON.stringify(about),
      };
    }),
  );
}

/**
 * The email about one notification, for the `core.email-send` job. The job
 * may run hours after the delivery, so it looks again: someone who has left
 * the organization or can no longer open the workspace is sent nothing, nor
 * is anyone once the module is off. The email is then recorded as failed
 * with `error.notification.withdrawn`.
 */
export function notificationEmail(services: {
  db: Database;
  /** The app's address, such as `https://media.example.com`. */
  publicUrl: string;
  registry: ModuleRegistry;
}): EmailKind {
  const { db, registry } = services;
  // Each link names the organization: whoever opens it may be working in
  // another of theirs.
  const absolute = (path: string, orgId: string) => {
    const url = new URL(path, services.publicUrl);
    url.searchParams.set(ORGANIZATION_PARAM, orgId);
    return url.href;
  };
  return {
    async render({ orgId, locale, secret }) {
      const withdrawn = () =>
        new EmailCancelled("error.notification.withdrawn");
      if (secret === undefined) throw withdrawn();
      const { userId, workspaceId, ...about } = JSON.parse(
        secret,
      ) as QueuedNotification;
      const recipient = { orgId, userId };
      const now = await asRecipient(db, recipient, async (tx) => {
        const [member] = await tx
          .select({ organizationName: organization.name })
          .from(membership)
          .innerJoin(organization, eq(organization.orgId, membership.orgId))
          .where(
            and(eq(membership.orgId, orgId), eq(membership.userId, userId)),
          );
        const modules = await shownModules(tx, registry, orgId);
        const labels = await workspaceLabels(
          tx,
          orgId,
          workspaceId === null ? [] : [workspaceId],
        );
        return {
          member,
          shown: modules.includes(about.moduleId),
          workspace: workspaceId === null ? null : labels.get(workspaceId),
        };
      });
      const { member, shown, workspace } = now;
      if (!member || !shown || workspace === undefined) throw withdrawn();
      const said = await renderNotification(
        db,
        registry,
        recipient,
        { ...about, workspace },
        locale,
      );
      return renderNotificationEmail(locale, {
        text: said.text,
        note: said.note,
        link: said.link === null ? null : absolute(said.link, orgId),
        settingsLink: absolute(SETTINGS_PATH, orgId),
        organizationName: member.organizationName,
      });
    },
  };
}
