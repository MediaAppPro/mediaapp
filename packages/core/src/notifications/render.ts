// A notification in words, on the server (#202): for what reaches people
// outside the app. The words and the link are the ones the inbox shows; both
// come from `notificationText` and `notificationLink` in shared, given what
// core or the sending module declares.
import {
  type Locale,
  type Notification,
  type NotificationKind,
  linkInWorkspace,
  notificationLink,
  notificationNote,
  notificationText,
} from "@mediaapp/shared";
import { and, eq, inArray } from "drizzle-orm";
import type { Database, Transaction } from "../db/client.ts";
import { membership, organization, user, workspaces } from "../db/schema.ts";
import type { ModuleRegistry } from "../modules/registry.ts";
import { notificationTypesOf } from "./core-types.ts";
import { type Recipient, asRecipient, shownModules } from "./inbox.ts";

/** What of a notification its words and its link are made from. */
export type NotificationToRender = Pick<
  Notification,
  "type" | "moduleId" | "actorId" | "params" | "target" | "workspace"
>;

/** A notification as plain text: nothing in it is escaped for HTML. */
export interface RenderedNotification {
  /** One line on what happened. */
  text: string;
  /** What someone wrote with it, exactly as written, or null. */
  note: string | null;
  /** The app path it opens, or null for none. */
  link: string | null;
}

/** What the sender declares for the type, while the module is on. */
function kindIn(
  registry: ModuleRegistry,
  modules: readonly string[],
  { type, moduleId }: NotificationToRender,
): NotificationKind | undefined {
  if (!modules.includes(moduleId) || !type.startsWith(`${moduleId}.`)) {
    return undefined;
  }
  const types = notificationTypesOf(registry, moduleId);
  const name = type.slice(moduleId.length + 1);
  return Object.hasOwn(types, name) ? types[name]?.kind : undefined;
}

/** The names of those of `userIds` who are members, by id. */
async function memberNames(
  tx: Transaction,
  orgId: string,
  userIds: Iterable<string | null>,
): Promise<ReadonlyMap<string, string>> {
  const ids = [...new Set(userIds)].filter((id) => id !== null);
  if (ids.length === 0) return new Map();
  const rows = await tx
    .select({ id: user.id, name: user.name })
    .from(membership)
    .innerJoin(user, eq(user.id, membership.userId))
    .where(and(eq(membership.orgId, orgId), inArray(membership.userId, ids)));
  return new Map(
    rows.filter(({ name }) => name.trim()).map(({ id, name }) => [id, name]),
  );
}

/**
 * The recipient's notifications in one language, in their order. A type
 * whose module is off, or whose line cannot be made, gets a line that names
 * the item, or else the workspace or the organization; a key is never shown.
 * Names are read as the recipient may read them, so a workspace they cannot
 * open is not named.
 */
export function renderNotifications(
  db: Database,
  registry: ModuleRegistry,
  recipient: Recipient,
  notifications: readonly NotificationToRender[],
  locale: Locale,
): Promise<RenderedNotification[]> {
  const { orgId } = recipient;
  return asRecipient(db, recipient, async (tx) => {
    const modules = await shownModules(tx, registry, orgId);
    const numbers = new Set(
      notifications.flatMap(({ workspace }) =>
        workspace ? [workspace.number] : [],
      ),
    );
    const named =
      numbers.size === 0
        ? []
        : await tx
            .select({
              number: workspaces.number,
              name: workspaces.name,
              archivedAt: workspaces.archivedAt,
            })
            .from(workspaces)
            .where(
              and(
                eq(workspaces.orgId, orgId),
                inArray(workspaces.number, [...numbers]),
              ),
            );
    const byNumber = new Map(named.map((one) => [one.number, one]));
    const [own] = await tx
      .select({ name: organization.name })
      .from(organization)
      .where(eq(organization.orgId, orgId));
    const people = await memberNames(
      tx,
      orgId,
      notifications.map(({ actorId }) => actorId),
    );
    return notifications.map((notification) => {
      const { actorId, moduleId } = notification;
      const kind = kindIn(registry, modules, notification);
      const workspace = notification.workspace
        ? byNumber.get(notification.workspace.number)
        : undefined;
      const link = notificationLink(kind, notification);
      return {
        text: notificationText(kind, notification, locale, {
          actor: actorId === null ? undefined : people.get(actorId),
          place: workspace?.name ?? own?.name,
        }),
        note: notificationNote(notification),
        link:
          link !== null && workspace && workspace.archivedAt === null
            ? linkInWorkspace(link, moduleId, workspace.number)
            : link,
      };
    });
  });
}

/** `renderNotifications` for one. */
export async function renderNotification(
  db: Database,
  registry: ModuleRegistry,
  recipient: Recipient,
  notification: NotificationToRender,
  locale: Locale,
): Promise<RenderedNotification> {
  const [rendered] = await renderNotifications(
    db,
    registry,
    recipient,
    [notification],
    locale,
  );
  if (!rendered) throw new Error("the notification was not rendered");
  return rendered;
}
