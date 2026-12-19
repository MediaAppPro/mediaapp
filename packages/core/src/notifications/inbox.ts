import { splitNotificationCursor, type Notification } from "@mediaapp/shared";
import { and, desc, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import type { Database, Transaction } from "../db/client.ts";
import {
  notificationMutes,
  notificationPreferences,
  notifications,
  organizationModule,
} from "../db/schema.ts";
import { CoreError } from "../errors.ts";
import { CORE_ID } from "../modules/core-permissions.ts";
import type { ModuleRegistry } from "../modules/registry.ts";
import { workspaceLabels } from "../workspaces/access.ts";
import { notificationTypesOf } from "./core-types.ts";

/** The signed-in user reading their own inbox in one organization. */
export interface Recipient {
  orgId: string;
  userId: string;
}

/**
 * Runs `work` in a transaction scoped to the organization and the user, so
 * Row-Level Security shows only the user's own notifications, preferences
 * and mutes.
 */
function asRecipient<T>(
  db: Database,
  { orgId, userId }: Recipient,
  work: (tx: Transaction) => Promise<T>,
): Promise<T> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`select set_config('app.org_id', ${orgId}, true)`);
    await tx.execute(sql`select set_config('app.user_id', ${userId}, true)`);
    return work(tx);
  });
}

/**
 * The installed modules the organization has enabled. A disabled module's
 * notifications and types are kept but not shown (#92).
 */
async function shownModules(
  tx: Transaction,
  registry: ModuleRegistry,
  orgId: string,
): Promise<string[]> {
  const rows = await tx
    .select({ moduleId: organizationModule.moduleId })
    .from(organizationModule)
    .where(
      and(
        eq(organizationModule.orgId, orgId),
        eq(organizationModule.enabled, true),
      ),
    );
  const enabled = new Set(rows.map((row) => row.moduleId));
  // Core's own types come first; core is always on.
  return [
    CORE_ID,
    ...registry.modules.map(({ id }) => id).filter((id) => enabled.has(id)),
  ];
}

/** The user's rows of the modules shown. */
const shown = ({ orgId, userId }: Recipient, modules: string[]) =>
  and(
    eq(notifications.orgId, orgId),
    eq(notifications.userId, userId),
    inArray(notifications.moduleId, modules),
  );

export interface InboxQuery {
  filter: "unread" | "all";
  /** From `nextCursor` of the previous page. */
  cursor?: string | undefined;
  limit: number;
}

export interface InboxPage {
  notifications: Notification[];
  nextCursor: string | null;
}

/** The inbox, newest first, a page at a time. */
export function listNotifications(
  db: Database,
  registry: ModuleRegistry,
  recipient: Recipient,
  { filter, cursor, limit }: InboxQuery,
): Promise<InboxPage> {
  return asRecipient(db, recipient, async (tx) => {
    const modules = await shownModules(tx, registry, recipient.orgId);
    if (modules.length === 0) return { notifications: [], nextCursor: null };
    const after = cursor ? splitNotificationCursor(cursor) : undefined;
    const rows = await tx
      .select({
        id: notifications.id,
        type: notifications.type,
        moduleId: notifications.moduleId,
        actorId: notifications.actorId,
        params: notifications.params,
        target: notifications.target,
        groupKey: notifications.groupKey,
        workspaceId: notifications.workspaceId,
        createdAt: notifications.createdAt,
        readAt: notifications.readAt,
        cursor: sql<string>`to_char(${notifications.createdAt} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') || '_' || ${notifications.id}`,
      })
      .from(notifications)
      .where(
        and(
          shown(recipient, modules),
          filter === "unread" ? isNull(notifications.readAt) : undefined,
          after
            ? sql`(${notifications.createdAt}, ${notifications.id}) < (${after.createdAt}::timestamptz, ${after.id}::uuid)`
            : undefined,
        ),
      )
      .orderBy(desc(notifications.createdAt), desc(notifications.id))
      .limit(limit + 1);
    const page = rows.slice(0, limit);
    // Named only when the recipient can open the workspace now (#105,
    // section 2); the Row-Level Security of the workspaces decides.
    const labels = await workspaceLabels(
      tx,
      recipient.orgId,
      page.flatMap((row) => (row.workspaceId ? [row.workspaceId] : [])),
    );
    return {
      notifications: page.map((row): Notification => {
        const workspace = row.workspaceId
          ? labels.get(row.workspaceId)
          : undefined;
        return {
          id: row.id,
          type: row.type,
          moduleId: row.moduleId,
          actorId: row.actorId,
          params: row.params as Notification["params"],
          target: row.target as Notification["target"],
          groupKey: row.groupKey,
          workspace: workspace ?? null,
          workspaceHidden: row.workspaceId !== null && workspace === undefined,
          createdAt: row.createdAt.toISOString(),
          readAt: row.readAt?.toISOString() ?? null,
        };
      }),
      nextCursor:
        rows.length > limit ? (page[page.length - 1]?.cursor ?? null) : null,
    };
  });
}

/** How many notifications the user has not read, of the modules shown. */
export function countUnreadNotifications(
  db: Database,
  registry: ModuleRegistry,
  recipient: Recipient,
): Promise<number> {
  return asRecipient(db, recipient, async (tx) => {
    const modules = await shownModules(tx, registry, recipient.orgId);
    if (modules.length === 0) return 0;
    const [row] = await tx
      .select({ count: sql<number>`count(*)::int` })
      .from(notifications)
      .where(and(shown(recipient, modules), isNull(notifications.readAt)));
    return row?.count ?? 0;
  });
}

/**
 * Marks the user's notifications read, or unread again. Ids of other users'
 * notifications, or of a disabled module's, change nothing. Returns how many
 * changed.
 */
export function markNotificationsRead(
  db: Database,
  registry: ModuleRegistry,
  recipient: Recipient,
  ids: readonly string[],
  read: boolean,
): Promise<number> {
  return asRecipient(db, recipient, async (tx) => {
    const modules = await shownModules(tx, registry, recipient.orgId);
    if (modules.length === 0 || ids.length === 0) return 0;
    const changed = await tx
      .update(notifications)
      .set({ readAt: read ? sql`now()` : null })
      .where(
        and(
          shown(recipient, modules),
          inArray(notifications.id, [...ids]),
          read ? isNull(notifications.readAt) : isNotNull(notifications.readAt),
        ),
      );
    return changed.rowCount ?? 0;
  });
}

/** Marks every unread notification shown as read. Returns how many. */
export function markAllNotificationsRead(
  db: Database,
  registry: ModuleRegistry,
  recipient: Recipient,
): Promise<number> {
  return asRecipient(db, recipient, async (tx) => {
    const modules = await shownModules(tx, registry, recipient.orgId);
    if (modules.length === 0) return 0;
    const changed = await tx
      .update(notifications)
      .set({ readAt: sql`now()` })
      .where(and(shown(recipient, modules), isNull(notifications.readAt)));
    return changed.rowCount ?? 0;
  });
}

/** A notification type with the user's current setting. */
export interface NotificationTypeSetting {
  type: string;
  moduleId: string;
  default: "on" | "off";
  enabled: boolean;
}

/** The types of every enabled module, in installation order. */
export function listNotificationTypes(
  db: Database,
  registry: ModuleRegistry,
  recipient: Recipient,
): Promise<NotificationTypeSetting[]> {
  return asRecipient(db, recipient, async (tx) => {
    const modules = await shownModules(tx, registry, recipient.orgId);
    const chosen = new Map(
      (
        await tx
          .select({
            type: notificationPreferences.type,
            enabled: notificationPreferences.enabled,
          })
          .from(notificationPreferences)
          .where(
            and(
              eq(notificationPreferences.orgId, recipient.orgId),
              eq(notificationPreferences.userId, recipient.userId),
            ),
          )
      ).map((row) => [row.type, row.enabled]),
    );
    return modules.flatMap((moduleId) =>
      Object.entries(notificationTypesOf(registry, moduleId)).map(
        ([name, declaration]) => {
          const type = `${moduleId}.${name}`;
          return {
            type,
            moduleId,
            default: declaration.default,
            enabled: chosen.get(type) ?? declaration.default === "on",
          };
        },
      ),
    );
  });
}

/**
 * Turns a type on or off for the user. Refused with
 * `error.notification.type_unknown` for a type no enabled module declares.
 */
export function setNotificationPreference(
  db: Database,
  registry: ModuleRegistry,
  recipient: Recipient,
  type: string,
  enabled: boolean,
): Promise<NotificationTypeSetting> {
  const dot = type.indexOf(".");
  const moduleId = type.slice(0, dot);
  const declaration = notificationTypesOf(registry, moduleId)[
    type.slice(dot + 1)
  ];
  return asRecipient(db, recipient, async (tx) => {
    const modules = await shownModules(tx, registry, recipient.orgId);
    if (dot < 1 || !declaration || !modules.includes(moduleId)) {
      throw new CoreError("error.notification.type_unknown", 404, { type });
    }
    await tx
      .insert(notificationPreferences)
      .values({ ...recipient, type, enabled })
      .onConflictDoUpdate({
        target: [
          notificationPreferences.orgId,
          notificationPreferences.userId,
          notificationPreferences.type,
        ],
        set: { enabled, updatedAt: sql`now()` },
      });
    return { type, moduleId, default: declaration.default, enabled };
  });
}

/** A group key the user muted. */
export interface NotificationMute {
  groupKey: string;
  createdAt: string;
}

const muteOf = (row: { groupKey: string; createdAt: Date }) => ({
  groupKey: row.groupKey,
  createdAt: row.createdAt.toISOString(),
});

/** The user's mutes, newest first. */
export function listNotificationMutes(
  db: Database,
  recipient: Recipient,
): Promise<NotificationMute[]> {
  return asRecipient(db, recipient, async (tx) =>
    (
      await tx
        .select({
          groupKey: notificationMutes.groupKey,
          createdAt: notificationMutes.createdAt,
        })
        .from(notificationMutes)
        .where(
          and(
            eq(notificationMutes.orgId, recipient.orgId),
            eq(notificationMutes.userId, recipient.userId),
          ),
        )
        .orderBy(desc(notificationMutes.createdAt))
    ).map(muteOf),
  );
}

/** "Stop notifications about this." Muting a key twice keeps the first. */
export function addNotificationMute(
  db: Database,
  recipient: Recipient,
  groupKey: string,
): Promise<NotificationMute> {
  return asRecipient(db, recipient, async (tx) => {
    await tx
      .insert(notificationMutes)
      .values({ ...recipient, groupKey })
      .onConflictDoNothing();
    const [row] = await tx
      .select({
        groupKey: notificationMutes.groupKey,
        createdAt: notificationMutes.createdAt,
      })
      .from(notificationMutes)
      .where(
        and(
          eq(notificationMutes.orgId, recipient.orgId),
          eq(notificationMutes.userId, recipient.userId),
          eq(notificationMutes.groupKey, groupKey),
        ),
      );
    if (!row) throw new Error("the mute was not written");
    return muteOf(row);
  });
}

/** Removes a mute; removing one that is not there does nothing. */
export async function removeNotificationMute(
  db: Database,
  recipient: Recipient,
  groupKey: string,
): Promise<void> {
  await asRecipient(db, recipient, (tx) =>
    tx
      .delete(notificationMutes)
      .where(
        and(
          eq(notificationMutes.orgId, recipient.orgId),
          eq(notificationMutes.userId, recipient.userId),
          eq(notificationMutes.groupKey, groupKey),
        ),
      ),
  );
}
