import { randomUUID } from "node:crypto";
import { type NotificationTarget, notifyInput } from "@mediaapp/shared";
import { sql } from "drizzle-orm";
import type { Database, Transaction } from "../db/client.ts";
import { isModuleEnabled } from "../modules/enabled.ts";
import { type QueuedJob, writeJob } from "../modules/outbox.ts";
import type { ModuleRegistry } from "../modules/registry.ts";
import type { MembershipServices } from "../organizations/organizations.ts";

/** Core's job that turns one `ctx.notify` into rows of the inbox. */
export const NOTIFICATION_DELIVERY_JOB = "core.notification-delivery";

/** What `ctx.notify` writes to the outbox for the delivery job. */
export interface NotificationDelivery {
  /** What caused it; unique per recipient in the inbox. */
  sourceId: string;
  moduleId: string;
  /** The full key, `<module-id>.<type>`. */
  type: string;
  to: string[];
  actorId: string | null;
  params: Record<string, unknown>;
  target: NotificationTarget | null;
  groupKey: string | null;
}

/**
 * Checks a `ctx.notify` call and writes its delivery job to the outbox in
 * `tx`. Throws, as a programming error, for a type the module did not
 * declare or input outside the bounds. Returns the source id.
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
  const declared = registry.module(moduleId)?.notifications ?? {};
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
  const { to, params, target, groupKey } = parsed.data;
  const actor = parsed.data.actorId ?? actorId;
  const sourceId = randomUUID();
  const recipients = [...new Set(to)];
  if (recipients.length === 0) return sourceId;
  const delivery: NotificationDelivery = {
    sourceId,
    moduleId,
    type: `${moduleId}.${type}`,
    to: recipients,
    actorId: actor,
    params,
    target: target ?? null,
    groupKey: groupKey ?? null,
  };
  await writeJob(tx, {
    id: randomUUID(),
    orgId,
    name: NOTIFICATION_DELIVERY_JOB,
    data: delivery,
    queuedAt: new Date().toISOString(),
    resumed: false,
    progress: null,
  });
  return sourceId;
}

/**
 * Runs `work` as the delivery job: in the organization, with no user, under
 * the setting that alone may insert notifications and read the recipients'
 * preferences and mutes.
 */
function asDelivery<T>(
  db: Database,
  orgId: string,
  work: (tx: Transaction) => Promise<T>,
): Promise<T> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`select set_config('app.org_id', ${orgId}, true)`);
    await tx.execute(
      sql`select set_config('app.notification_delivery', 'on', true)`,
    );
    return work(tx);
  });
}

/**
 * The delivery job (#92). Writes nothing if the sending module is not
 * installed or is disabled for the organization, or no longer declares the
 * type. Otherwise writes one row per recipient who is a member, is not the
 * actor, has the type on and has not muted the group key. A recipient who
 * already has a row for the source gets nothing more, so a repeated
 * delivery adds nothing. Returns how many rows it wrote.
 */
export async function deliverNotification(
  services: MembershipServices,
  registry: ModuleRegistry,
  job: Pick<QueuedJob, "orgId" | "data">,
): Promise<number> {
  const { orgId } = job;
  const delivery = job.data as NotificationDelivery;
  const declaration = registry.module(delivery.moduleId)?.notifications?.[
    delivery.type.slice(delivery.moduleId.length + 1)
  ];
  if (!declaration) return 0;
  if (!(await isModuleEnabled(services, orgId, delivery.moduleId))) return 0;
  const recipients = delivery.to.filter((id) => id !== delivery.actorId);
  if (recipients.length === 0) return 0;

  const muted = delivery.groupKey
    ? sql`and not exists (
        select 1 from core.notification_mutes u
        where u.org_id = m.org_id and u.user_id = m.user_id
          and u.group_key = ${delivery.groupKey})`
    : sql``;
  // The only unique key a new row can repeat is (user_id, source_id). Naming
  // it would make PostgreSQL apply the recipient's read policy to the row.
  return asDelivery(services.db, orgId, async (tx) => {
    const result = await tx.execute(sql`
      insert into core.notifications
        (org_id, user_id, type, module_id, actor_id, params, target, group_key, source_id)
      select m.org_id, m.user_id, ${delivery.type}, ${delivery.moduleId},
             -- Null if the actor's account was deleted since.
             (select u.id from auth.user u where u.id = ${delivery.actorId}::uuid),
             ${JSON.stringify(delivery.params)}::jsonb,
             ${delivery.target ? JSON.stringify(delivery.target) : null}::jsonb,
             ${delivery.groupKey}, ${delivery.sourceId}::uuid
      from core.membership m
      where m.org_id = ${orgId}
        and m.user_id in (${sql.join(
          recipients.map((id) => sql`${id}::uuid`),
          sql`, `,
        )})
        and coalesce(
          (select p.enabled from core.notification_preferences p
           where p.org_id = m.org_id and p.user_id = m.user_id
             and p.type = ${delivery.type}),
          ${declaration.default === "on"})
        ${muted}
      on conflict do nothing`);
    return result.rowCount ?? 0;
  });
}
