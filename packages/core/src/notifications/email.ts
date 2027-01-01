// Notifications by email (#202). In the transaction that fills the inbox, the
// delivery job queues an email for each person the email channel reaches, or
// keeps the notification for their next summary if they chose one. The
// `core.email-send` job renders and sends the email.
import { type EmailFrequency, LOCALES } from "@mediaapp/shared";
import { type SQL, sql } from "drizzle-orm";
import type { Database, Transaction } from "../db/client.ts";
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
import { emailIdOf } from "./email-id.ts";
import { SETTINGS_PATH, memberIn, organizationLink } from "./email-parts.ts";
import { asRecipient, shownModules } from "./inbox.ts";
import { type NotificationToRender, renderNotification } from "./render.ts";
import { addToSummaries } from "./summaries.ts";

/**
 * What a queued email is about, and for whom. It travels sealed, so what it
 * says is in neither the queue nor the delivery record.
 */
interface QueuedNotification extends Omit<NotificationToRender, "workspace"> {
  userId: string;
  workspaceId: string | null;
}

/** The email about one source's notification to one person. */
const emailOf = (sourceId: string, userId: string) =>
  emailIdOf(NOTIFICATION_EMAIL, sourceId, userId);

/**
 * Queues, in `tx`, an email for each member that `reached` (a condition on
 * `core.membership m`) selects, in their own language or else the
 * organization's; for one who chose a summary, it goes in their next one
 * instead. Someone who has either for this source already gets nothing more,
 * whatever they have chosen since.
 */
export async function queueNotificationEmails(
  tx: Transaction,
  encryptionKey: Buffer,
  orgId: string,
  delivery: NotificationDelivery,
  reached: SQL,
): Promise<void> {
  const { sourceId, type, moduleId, actorId, params, target } = delivery;
  // One run at a time for a source: between two, a person may have changed
  // their choice, and the later must see what the earlier wrote.
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${`core.notification-email:${sourceId}`}, 0))`,
  );
  const { rows } = await tx.execute<{
    id: string;
    email: string;
    locale: string | null;
    frequency: EmailFrequency;
  }>(sql`
    select u.id::text as id, u.email, u.locale,
           coalesce(c.frequency, 'each') as frequency
      from core.membership m
      join auth.user u on u.id = m.user_id
      left join core.notification_email_choices c
        on c.org_id = m.org_id and c.user_id = m.user_id
     where ${reached}
       and not exists (
         select 1 from core.notification_summary_items i
          where i.org_id = m.org_id and i.user_id = m.user_id
            and i.source_id = ${sourceId})
     order by m.user_id`);
  // One address that email cannot be sent to must not hold up the others.
  const reachable = rows.filter(({ email }) => isPlainAddress(email));
  const people = reachable.filter(({ frequency }) => frequency === "each");
  const later = reachable.flatMap(({ id, frequency }) =>
    frequency === "each" ? [] : [{ id, frequency }],
  );
  if (later.length > 0) {
    const ids = later.map(({ id }) => emailOf(sourceId, id));
    const sent = await tx.execute<{ id: string }>(
      sql`select id::text from core.email_deliveries
           where id = any(${sql.param(ids)}::uuid[])`,
    );
    const already = new Set(sent.rows.map(({ id }) => id));
    await addToSummaries(
      tx,
      orgId,
      delivery,
      later.filter(({ id }) => !already.has(emailOf(sourceId, id))),
    );
  }
  if (people.length === 0) return;
  const fallback = await languageFor(tx, orgId, null);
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
        id: emailOf(sourceId, userId),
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
  const { db, registry, publicUrl } = services;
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
        const member = await memberIn(tx, recipient);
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
        link:
          said.link === null
            ? null
            : organizationLink(publicUrl, said.link, orgId),
        settingsLink: organizationLink(publicUrl, SETTINGS_PATH, orgId),
        organizationName: member.organizationName,
      });
    },
  };
}
