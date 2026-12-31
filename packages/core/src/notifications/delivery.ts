import { randomUUID } from "node:crypto";
import { type NotificationTarget, notifyInput } from "@mediaapp/shared";
import { type SQL, sql } from "drizzle-orm";
import { DrizzleQueryError } from "drizzle-orm/errors";
import {
  type Database,
  type Transaction,
  withOrgContext,
} from "../db/client.ts";
import { isModuleEnabled } from "../modules/enabled.ts";
import type { EmailService } from "../email/test-email.ts";
import type { NotificationTypeDeclaration } from "../modules/manifest.ts";
import { type QueuedJob, writeJobs } from "../modules/outbox.ts";
import type { ModuleRegistry } from "../modules/registry.ts";
import { CORE_ID } from "../modules/core-permissions.ts";
import type { MembershipServices } from "../organizations/organizations.ts";
import { usersWhoCanOpen } from "../workspaces/access.ts";
import {
  EMAIL_CHANNEL,
  INBOX_CHANNEL,
  type NotificationChannel,
  isFixed,
  isOnByDefault,
} from "./channels.ts";
import { CORE_NOTIFICATIONS, notificationTypesOf } from "./core-types.ts";
import { queueNotificationEmails } from "./email.ts";
import { notificationRuleFor } from "./settings.ts";

/** Core's job that turns one `ctx.notify` into rows of the inbox and emails. */
export const NOTIFICATION_DELIVERY_JOB = "core.notification-delivery";

/** What `ctx.notify` writes to the outbox for the delivery job. */
export interface NotificationDelivery {
  /** What caused it; unique per recipient in the inbox. */
  sourceId: string;
  moduleId: string;
  /** The full key, `<module-id>.<type>`. */
  type: string;
  to: string[];
  /**
   * Teams whose members receive it too, expanded at delivery (#103). Absent
   * in a job written before teams could be notified.
   */
  teams?: string[];
  actorId: string | null;
  params: Record<string, unknown>;
  target: NotificationTarget | null;
  groupKey: string | null;
  /** The workspace a workspace-scoped type is about; null otherwise. */
  workspaceId?: string | null;
}

/**
 * Checks a `ctx.notify` call and writes its delivery job to the outbox in
 * `tx`. Throws, as a programming error, for a type the module did not
 * declare, input outside the bounds, a workspace-scoped type sent without
 * `workspace` and an organization-scoped one sent with it. The workspace
 * is only ever the one given, never `ctx.workspace` (#105). Returns the
 * source id.
 */
export async function writeNotification(
  tx: Transaction,
  registry: ModuleRegistry,
  orgId: string,
  moduleId: string,
  actorId: string | null,
  type: string,
  input: unknown,
): Promise<string> {
  const { sourceId, jobs } = deliveryOf(
    notificationTypesOf(registry, moduleId),
    orgId,
    moduleId,
    actorId,
    type,
    input,
  );
  await writeJobs(tx, jobs);
  return sourceId;
}

/**
 * Writes, in `tx`, a notification of one of core's own types (#103), with
 * the same checks as `writeNotification`.
 */
export async function writeCoreNotification(
  tx: Transaction,
  orgId: string,
  actorId: string | null,
  type: string,
  input: unknown,
): Promise<void> {
  await writeCoreNotifications(tx, orgId, actorId, [{ type, input }]);
}

/** One of core's own types, and what `ctx.notify` would be given with it. */
export interface CoreNotification {
  type: string;
  input: unknown;
}

/** `writeCoreNotification` for several, in few statements. */
export async function writeCoreNotifications(
  tx: Transaction,
  orgId: string,
  actorId: string | null,
  notifications: readonly CoreNotification[],
): Promise<void> {
  await writeJobs(
    tx,
    notifications.flatMap(
      ({ type, input }) =>
        deliveryOf(CORE_NOTIFICATIONS, orgId, CORE_ID, actorId, type, input)
          .jobs,
    ),
  );
}

/** Checks a notification and gives its delivery job: none without recipients. */
function deliveryOf(
  declared: Readonly<Record<string, NotificationTypeDeclaration>>,
  orgId: string,
  moduleId: string,
  actorId: string | null,
  type: string,
  input: unknown,
): { sourceId: string; jobs: QueuedJob[] } {
  if (!Object.hasOwn(declared, type)) {
    throw new Error(
      `module "${moduleId}" sends notification "${type}", which is not under its notifications`,
    );
  }
  const parsed = notifyInput.safeParse(input);
  if (!parsed.success) {
    const fields = parsed.error.issues.map((issue) => issue.path.join("."));
    throw new Error(
      `ctx.notify("${type}") was given invalid input at: ${fields.join(", ")}`,
    );
  }
  const { to, teams, params, target, groupKey, workspace } = parsed.data;
  const scope = declared[type]?.scope;
  if (scope === "workspace" && workspace === undefined) {
    throw new Error(
      `ctx.notify("${type}") needs a workspace: the type has scope "workspace", so it is sent with the id of the workspace it is about`,
    );
  }
  if (scope !== "workspace" && workspace !== undefined) {
    throw new Error(
      `ctx.notify("${type}") was given a workspace, but the type has scope "organization"`,
    );
  }
  const actor = parsed.data.actorId ?? actorId;
  const sourceId = randomUUID();
  const recipients = [...new Set(to.map((id) => id.toLowerCase()))];
  const teamIds = [...new Set(teams.map((id) => id.toLowerCase()))];
  if (recipients.length === 0 && teamIds.length === 0) {
    return { sourceId, jobs: [] };
  }
  const delivery: NotificationDelivery = {
    sourceId,
    moduleId,
    type: `${moduleId}.${type}`,
    to: recipients,
    teams: teamIds,
    actorId: actor,
    params,
    target: target ?? null,
    groupKey: groupKey ?? null,
    workspaceId: workspace?.toLowerCase() ?? null,
  };
  return {
    sourceId,
    jobs: [
      {
        id: randomUUID(),
        orgId,
        name: NOTIFICATION_DELIVERY_JOB,
        data: delivery,
        queuedAt: new Date().toISOString(),
        resumed: false,
        progress: null,
      },
    ],
  };
}

/**
 * Runs `work` as the delivery job: in the organization, with no user, under
 * the setting that alone may insert notifications and read the recipients'
 * preferences and mutes. The organization's rules need no setting: whoever
 * acts in the organization reads them.
 */
async function asDelivery<T>(
  db: Database,
  orgId: string,
  work: (tx: Transaction) => Promise<T>,
): Promise<T> {
  const delivering = db.transaction(async (tx) => {
    await tx.execute(sql`select set_config('app.org_id', ${orgId}, true)`);
    await tx.execute(
      sql`select set_config('app.notification_delivery', 'on', true)`,
    );
    return work(tx);
  });
  try {
    return await delivering;
  } catch (error) {
    throw withoutValues(error);
  }
}

/**
 * A failed query's error quotes its values, which here are addresses and what
 * people wrote. A failed job's error is logged, reported and kept with the
 * job, so only what names the fault is left: PostgreSQL's code and
 * constraint, or the code of a lost connection.
 */
function withoutValues(error: unknown): unknown {
  if (!(error instanceof DrizzleQueryError)) return error;
  const { code, constraint } = (error.cause ?? {}) as Record<string, unknown>;
  const fault = [code, constraint].filter((part) => typeof part === "string");
  return new Error(
    `a query of the notification delivery failed: ${fault.join(" ") || "unknown"}`,
  );
}

/**
 * The members of the active teams among `teamIds`, as they are now (#103),
 * in one query acting for the organization. An archived team, and an id
 * that names no team of the organization, adds nobody.
 */
async function membersOfTeams(
  db: Database,
  orgId: string,
  teamIds: readonly string[],
): Promise<string[]> {
  if (teamIds.length === 0) return [];
  const { rows } = await withOrgContext(db, orgId, (tx) =>
    tx.execute<{ user_id: string }>(sql`
      select distinct tm.user_id::text as user_id
        from core.team_member tm
        join core.team t
          on t.org_id = tm.org_id and t.id = tm.team_id
         and t.archived_at is null
       where tm.org_id = ${orgId}
         and tm.team_id = any(${sql.param([...teamIds])}::uuid[])
       order by 1`),
  );
  return rows.map((row) => row.user_id);
}

/**
 * Who among `recipients` the channel reaches, as a condition on
 * `core.membership m`; undefined when the organization has it off. The
 * organization's rule comes first (#202): one that is required reaches each
 * of them, whatever they chose or muted. `tx` is a delivery's.
 */
async function reachedIn(
  tx: Transaction,
  orgId: string,
  { type, groupKey }: NotificationDelivery,
  declaration: NotificationTypeDeclaration,
  recipients: readonly string[],
  channel: NotificationChannel,
): Promise<SQL | undefined> {
  const rule = await notificationRuleFor(tx, orgId, type, declaration, channel);
  if (rule === "off") return undefined;
  const listed = sql`m.org_id = ${orgId}
        and m.user_id = any(${sql.param([...recipients])}::uuid[])`;
  if (isFixed(rule)) return listed;
  const wanted = sql`${listed}
        and coalesce(
          (select p.enabled from core.notification_preferences p
           where p.org_id = m.org_id and p.user_id = m.user_id
             and p.type = ${type}
             and p.channel = ${channel.id}),
          ${isOnByDefault(rule)})`;
  if (!groupKey) return wanted;
  return sql`${wanted}
        and not exists (
          select 1 from core.notification_mutes u
          where u.org_id = m.org_id and u.user_id = m.user_id
            and u.group_key = ${groupKey})`;
}

export interface DeliveryServices extends MembershipServices {
  /** The install's email. Without a transport, nothing is sent by email. */
  email?: EmailService | undefined;
  /** Seals what a queued email says. No email is queued without it. */
  encryptionKey?: Buffer | undefined;
}

/**
 * The delivery job (#92). Writes nothing if the sending module is not
 * installed or is disabled for the organization, or no longer declares the
 * type. Otherwise writes one row per recipient, named directly or a member
 * of a notified team when it runs (#103), who is a member, is not the
 * actor, has the type on in the inbox and has not muted the group key; for
 * a workspace-scoped type, only to those who can open its workspace, with
 * the workspace's id on the row (#105). In the same transaction it queues an
 * email for each of the same people whom the email channel reaches (#202),
 * while the install has email set up. A recipient who already has a row or
 * an email for the source gets nothing more, so a repeated delivery adds
 * nothing for them; it would still reach someone who joined a notified team
 * since the first run (#65).
 * Returns how many rows it wrote to the inbox.
 */
export async function deliverNotification(
  services: DeliveryServices,
  registry: ModuleRegistry,
  job: Pick<QueuedJob, "orgId" | "data">,
): Promise<number> {
  const { orgId } = job;
  const delivery = job.data as NotificationDelivery;
  const declaration = notificationTypesOf(registry, delivery.moduleId)[
    delivery.type.slice(delivery.moduleId.length + 1)
  ];
  if (!declaration) return 0;
  // Core is always on; a module only while enabled.
  if (
    delivery.moduleId !== CORE_ID &&
    !(await isModuleEnabled(services, orgId, delivery.moduleId))
  ) {
    return 0;
  }
  const workspaceId = delivery.workspaceId ?? null;
  if ((declaration.scope === "workspace") !== (workspaceId !== null)) return 0;
  const actorId = delivery.actorId?.toLowerCase() ?? null;
  const listed = new Set([
    ...delivery.to.map((id) => id.toLowerCase()),
    ...(await membersOfTeams(services.db, orgId, delivery.teams ?? [])),
  ]);
  const others = [...listed].filter((id) => id !== actorId);
  const recipients =
    workspaceId === null
      ? others
      : await usersWhoCanOpen(services.db, orgId, others, workspaceId);
  if (recipients.length === 0) return 0;

  return asDelivery(services.db, orgId, async (tx) => {
    const reached = (channel: NotificationChannel) =>
      reachedIn(tx, orgId, delivery, declaration, recipients, channel);

    if (services.email?.transport && services.encryptionKey) {
      const byEmail = await reached(EMAIL_CHANNEL);
      if (byEmail) {
        await queueNotificationEmails(
          tx,
          services.encryptionKey,
          orgId,
          delivery,
          byEmail,
        );
      }
    }

    const inInbox = await reached(INBOX_CHANNEL);
    if (!inInbox) return 0;
    // The only unique key a new row can repeat is (user_id, source_id). Naming
    // it would make PostgreSQL apply the recipient's read policy to the row.
    const result = await tx.execute(sql`
      insert into core.notifications
        (org_id, user_id, type, module_id, actor_id, params, target, group_key,
         workspace_id, source_id)
      select m.org_id, m.user_id, ${delivery.type}, ${delivery.moduleId},
             -- Null if the actor's account was deleted since.
             (select u.id from auth.user u where u.id = ${delivery.actorId}::uuid),
             ${JSON.stringify(delivery.params)}::jsonb,
             ${delivery.target ? JSON.stringify(delivery.target) : null}::jsonb,
             ${delivery.groupKey}, ${workspaceId}::uuid, ${delivery.sourceId}::uuid
      from core.membership m
      where ${inInbox}
      on conflict do nothing`);
    return result.rowCount ?? 0;
  });
}
