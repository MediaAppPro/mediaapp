// Summaries by email (#202), for people who chose one a day or a week. The
// delivery job writes down what email would have told them; the job here
// queues one email for each person when the organization's hour comes, and
// the `core.email-send` job renders and sends it.
import {
  DEFAULT_SUMMARY_TIMES,
  LOCALES,
  type SummaryFrequency,
} from "@mediaapp/shared";
import { type SQL, sql } from "drizzle-orm";
import type { Database, Transaction } from "../db/client.ts";
import { isPlainAddress } from "../email/config.ts";
import {
  NOTIFICATION_SUMMARY_EMAIL,
  renderNotificationSummaryEmail,
} from "../email/notification-summary.ts";
import {
  EmailCancelled,
  type EmailKind,
  type EmailToQueue,
  queueEmails,
} from "../email/send.ts";
import type { DailyJob } from "../modules/daily-jobs.ts";
import type { ModuleRegistry } from "../modules/registry.ts";
import { languageFor } from "../organizations/settings.ts";
import { workspaceLabels } from "../workspaces/access.ts";
import type { NotificationDelivery } from "./delivery.ts";
import { emailIdOf } from "./email-id.ts";
import { SETTINGS_PATH, memberIn, organizationLink } from "./email-parts.ts";
import { asRecipient, shownModules } from "./inbox.ts";
import { withoutValues } from "./query-errors.ts";
import { type NotificationToRender, renderNotifications } from "./render.ts";
import { summaryTimesOf } from "./settings.ts";

const INBOX_PATH = "/inbox";

/**
 * How many notifications a summary lists. One that went to email only is
 * listed whatever the number, as it is nowhere else; the newest of those in
 * the inbox fill the rest, and how many more wait there is one line.
 */
export const SUMMARY_LISTED = 100;

/**
 * How long what a summary held is kept after its email was sent or given
 * up, so that a delivery that runs again finds it. Longer than the queue
 * keeps a job.
 */
const KEPT_DAYS = 8;

/**
 * Writes down, in `tx`, a notification for the next summary of each of
 * `people`. Nothing is written for someone who has it already.
 */
export async function addToSummaries(
  tx: Transaction,
  orgId: string,
  delivery: NotificationDelivery,
  people: readonly { id: string; frequency: SummaryFrequency }[],
): Promise<void> {
  if (people.length === 0) return;
  // The unique key is not named, as in the delivery to the inbox: PostgreSQL
  // would apply the recipient's read policy to the rows.
  await tx.execute(sql`
    insert into core.notification_summary_items
      (org_id, user_id, source_id, frequency, type, module_id, actor_id,
       params, target, workspace_id)
    select ${orgId}::uuid, p.user_id, ${delivery.sourceId}::uuid, p.frequency,
           ${delivery.type}, ${delivery.moduleId},
           -- Null if the actor's account was deleted since.
           (select u.id from auth.user u where u.id = ${delivery.actorId}::uuid),
           ${JSON.stringify(delivery.params)}::jsonb,
           ${delivery.target ? JSON.stringify(delivery.target) : null}::jsonb,
           ${delivery.workspaceId ?? null}::uuid
      from unnest(${sql.param(people.map(({ id }) => id))}::uuid[],
                  ${sql.param(people.map(({ frequency }) => frequency))}::text[])
           as p (user_id, frequency)
    on conflict do nothing`);
}

/**
 * Runs `work` under the setting that reaches what waits for a summary: in
 * one organization, or with none to find the organizations.
 */
function asSummaries<T>(
  db: Database,
  orgId: string | undefined,
  work: (tx: Transaction) => Promise<T>,
): Promise<T> {
  return db.transaction(async (tx) => {
    await tx.execute(
      sql`select set_config('app.notification_summaries', 'on', true)`,
    );
    if (orgId !== undefined) {
      await tx.execute(sql`select set_config('app.org_id', ${orgId}, true)`);
    }
    return work(tx);
  });
}

/**
 * The last moments, at `now` or before, that the organization's daily and
 * weekly summaries were due, in seconds since 1970. PostgreSQL reads the
 * hour on the clock of the time zone, day by day, so it follows a change of
 * clocks. An hour the clocks skip is the one they skip to, and one they
 * repeat comes once.
 */
async function lastDue(
  tx: Transaction,
  orgId: string,
  now: Date,
): Promise<Readonly<Record<SummaryFrequency, number>>> {
  const { rows } = await tx.execute<{ daily: number; weekly: number }>(sql`
    with times as (
      select coalesce(t.hour, ${DEFAULT_SUMMARY_TIMES.hour}) as hour,
             coalesce(t.time_zone, ${DEFAULT_SUMMARY_TIMES.timeZone}) as zone,
             coalesce(t.weekday, ${DEFAULT_SUMMARY_TIMES.weekday}) as weekday
        from (select ${orgId}::uuid as org_id) o
        left join core.notification_summary_times t on t.org_id = o.org_id
    ), days as (
      select (${now.toISOString()}::timestamptz at time zone zone)::date - back as day,
             hour, zone, weekday
        from times, generate_series(0, 8) as back
    ), moments as (
      select (day + make_interval(hours => hour)) at time zone zone as moment,
             extract(isodow from day) = weekday as weekly
        from days
    )
    select extract(epoch from max(moment))::int as daily,
           extract(epoch from max(moment) filter (where weekly))::int as weekly
      from moments
     where moment <= ${now.toISOString()}::timestamptz`);
  const [due] = rows;
  if (!due) throw new Error("no summary was ever due");
  return due;
}

/** What waits for a summary that is due, as a condition on the items `i`. */
const waiting = (
  orgId: string,
  due: Readonly<Record<SummaryFrequency, number>>,
): SQL => sql`i.org_id = ${orgId}
     and i.email_id is null
     and i.created_at < to_timestamp(
       case i.frequency when 'weekly' then ${due.weekly}::int else ${due.daily}::int end)`;

/** Queues the summaries of one organization that are due. */
async function queueSummariesOf(
  tx: Transaction,
  encryptionKey: Buffer,
  orgId: string,
  now: Date,
): Promise<number> {
  // One run at a time, so that the next finds what this one queued.
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${`core.notification-summaries:${orgId}`}, 0))`,
  );
  await tx.execute(sql`
    delete from core.notification_summary_items i
     using core.email_deliveries d
     where i.org_id = ${orgId} and d.org_id = i.org_id and d.id = i.email_id
       and coalesce(d.sent_at, d.failed_at) < now() - make_interval(days => ${KEPT_DAYS})`);

  const due = await lastDue(tx, orgId, now);
  // What they have read, and what waits for someone who left, goes in none.
  await tx.execute(sql`
    delete from core.notification_summary_items i
     where ${waiting(orgId, due)}
       and (exists (
              select 1 from core.notifications n
               where n.org_id = i.org_id and n.user_id = i.user_id
                 and n.source_id = i.source_id and n.read_at is not null)
            or not exists (
              select 1 from core.membership m
               where m.org_id = i.org_id and m.user_id = i.user_id))`);
  const { rows } = await tx.execute<{
    id: string;
    frequency: SummaryFrequency;
    email: string;
    locale: string | null;
  }>(sql`
    select distinct i.user_id::text as id, i.frequency, u.email, u.locale
      from core.notification_summary_items i
      join auth.user u on u.id = i.user_id
     where ${waiting(orgId, due)}`);
  // One address that email cannot be sent to must not hold up the others.
  const people = rows.filter(({ email }) => isPlainAddress(email));
  if (people.length === 0) return 0;

  const fallback = await languageFor(tx, orgId, null);
  const summaries = people.map(({ id: userId, frequency, email, locale }) => {
    // One for each time it is due. What was delivered just before and seen
    // only after waits for the next.
    const id = emailIdOf(
      NOTIFICATION_SUMMARY_EMAIL,
      orgId,
      userId,
      frequency,
      String(due[frequency]),
    );
    const about: QueuedSummary = { userId, frequency };
    const queued: EmailToQueue & { id: string } = {
      id,
      orgId,
      type: NOTIFICATION_SUMMARY_EMAIL,
      to: email,
      locale: LOCALES.find((own) => own === locale) ?? fallback,
      ref: id,
      secret: JSON.stringify(about),
    };
    return { ...about, queued };
  });
  const fresh = new Set(
    await queueEmails(
      tx,
      encryptionKey,
      summaries.map(({ queued }) => queued),
    ),
  );
  const taken = summaries.filter(({ queued }) => fresh.has(queued.id));
  if (taken.length === 0) return 0;
  await tx.execute(sql`
    update core.notification_summary_items i
       set email_id = s.email_id
      from unnest(${sql.param(taken.map(({ queued }) => queued.id))}::uuid[],
                  ${sql.param(taken.map(({ userId }) => userId))}::uuid[],
                  ${sql.param(taken.map(({ frequency }) => frequency))}::text[])
           as s (email_id, user_id, frequency)
     where ${waiting(orgId, due)}
       and i.user_id = s.user_id and i.frequency = s.frequency`);
  return taken.length;
}

/**
 * Queues every summary that is due, in each organization with something
 * waiting, and returns how many. What waits is taken by the email in the
 * transaction that queues it, so nothing is sent twice however often this
 * runs, and what a run missed goes out in the next. One organization that
 * fails does not hold up the others.
 */
export async function queueNotificationSummaries(
  db: Database,
  encryptionKey: Buffer,
  { now = new Date() }: { now?: Date } = {},
): Promise<number> {
  const { rows } = await asSummaries(db, undefined, (tx) =>
    tx.execute<{ org_id: string }>(
      sql`select distinct org_id::text from core.notification_summary_items`,
    ),
  );
  let queued = 0;
  const failures: unknown[] = [];
  for (const { org_id: orgId } of rows) {
    try {
      queued += await asSummaries(db, orgId, (tx) =>
        queueSummariesOf(tx, encryptionKey, orgId, now),
      );
    } catch (error) {
      failures.push(withoutValues(error, "the notification summaries"));
    }
  }
  if (failures.length > 0) throw failures[0];
  return queued;
}

/**
 * The job that queues summaries. Every quarter of an hour, because there
 * are time zones whose hours start at a half or a quarter of one.
 */
export function notificationSummariesJob(
  db: Database,
  encryptionKey: Buffer,
): DailyJob {
  return {
    name: "core.notification-summaries",
    at: "every quarter of an hour",
    run: () => queueNotificationSummaries(db, encryptionKey),
  };
}

/** Whose summary a queued email is, and which. It travels sealed. */
interface QueuedSummary {
  userId: string;
  frequency: SummaryFrequency;
}

/** One notification of a summary, as it is read for its email. */
interface SummaryRow extends Record<string, unknown> {
  type: string;
  module_id: string;
  actor_id: string | null;
  params: NotificationToRender["params"];
  target: NotificationToRender["target"];
  workspace_id: string | null;
  day: string;
  total: number;
}

/**
 * The email with a summary, for the `core.email-send` job. It looks again
 * when it is made: what was read since is left out, and so is what is about
 * a workspace the person can no longer open or from a module that is off.
 * With nothing left, or for someone who has left the organization, nothing
 * is sent, and the email is recorded as failed with
 * `error.notification.withdrawn`.
 */
export function notificationSummaryEmail(services: {
  db: Database;
  /** The app's address, such as `https://media.example.com`. */
  publicUrl: string;
  registry: ModuleRegistry;
}): EmailKind {
  const { db, registry, publicUrl } = services;
  return {
    async render({ orgId, locale, ref, secret }) {
      const withdrawn = () =>
        new EmailCancelled("error.notification.withdrawn");
      if (ref === undefined || secret === undefined) throw withdrawn();
      const { userId, frequency } = JSON.parse(secret) as QueuedSummary;
      const recipient = { orgId, userId };
      const now = await asRecipient(db, recipient, async (tx) => {
        const member = await memberIn(tx, recipient);
        if (!member) return undefined;
        const modules = await shownModules(tx, registry, orgId);
        const { timeZone } = await summaryTimesOf(tx, orgId);
        // Row-Level Security shows the workspaces they can open, and their
        // own items and notifications.
        const { rows } = await tx.execute<SummaryRow>(sql`
          with unread as (
            select i.*, n.id is not null as in_inbox
              from core.notification_summary_items i
              left join core.notifications n
                on n.org_id = i.org_id and n.user_id = i.user_id
               and n.source_id = i.source_id
             where i.org_id = ${orgId} and i.user_id = ${userId}
               and i.email_id = ${ref}
               and n.read_at is null
               and i.module_id = any(${sql.param(modules)}::text[])
               and (i.workspace_id is null or exists (
                 select 1 from core.workspaces w
                  where w.org_id = i.org_id and w.id = i.workspace_id))
          ), placed as (
            select *, count(*) over () as total,
                   count(*) filter (where not in_inbox) over () as email_only,
                   row_number() over (
                     partition by in_inbox
                     order by created_at desc, source_id desc) as place
              from unread
          )
          select type, module_id, actor_id::text, params, target,
                 workspace_id::text, total::int,
                 to_char(created_at at time zone ${timeZone}, 'YYYY-MM-DD') as day
            from placed
           where not in_inbox or place <= ${SUMMARY_LISTED}::int - email_only
           order by created_at desc, source_id desc`);
        const labels = await workspaceLabels(
          tx,
          orgId,
          rows.flatMap((row) => (row.workspace_id ? [row.workspace_id] : [])),
        );
        return { member, rows, labels };
      });
      const [first] = now?.rows ?? [];
      if (!now || !first) throw withdrawn();
      const { member, rows, labels } = now;
      const said = await renderNotifications(
        db,
        registry,
        recipient,
        rows.map((row) => ({
          type: row.type,
          moduleId: row.module_id,
          actorId: row.actor_id,
          params: row.params,
          target: row.target,
          workspace:
            (row.workspace_id ? labels.get(row.workspace_id) : undefined) ??
            null,
        })),
        locale,
      );
      const link = (path: string) => organizationLink(publicUrl, path, orgId);
      const listed = said.map(({ text, note, link: path }, index) => ({
        day: rows[index]?.day,
        shown: { text, note, link: path === null ? null : link(path) },
      }));
      return renderNotificationSummaryEmail(locale, {
        frequency,
        days: [...new Set(rows.map(({ day }) => day))].map((day) => ({
          day,
          notifications: listed
            .filter((one) => one.day === day)
            .map(({ shown }) => shown),
        })),
        more: first.total - rows.length,
        inboxLink: link(INBOX_PATH),
        settingsLink: link(SETTINGS_PATH),
        organizationName: member.organizationName,
      });
    },
  };
}
