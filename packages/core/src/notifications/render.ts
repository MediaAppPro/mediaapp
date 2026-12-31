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
import { and, eq } from "drizzle-orm";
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

/** The name of a member; undefined for someone who has left. */
async function memberName(
  tx: Transaction,
  orgId: string,
  userId: string | null,
): Promise<string | undefined> {
  if (userId === null) return undefined;
  const [row] = await tx
    .select({ name: user.name })
    .from(membership)
    .innerJoin(user, eq(user.id, membership.userId))
    .where(and(eq(membership.orgId, orgId), eq(membership.userId, userId)));
  return row?.name.trim() ? row.name : undefined;
}

/**
 * A notification of the recipient's in one language. A type whose module is
 * off, or whose line cannot be made, gets a line that names the item, or else
 * the workspace or the organization; a key is never shown. Names are read as
 * the recipient may read them, so a workspace they cannot open is not named.
 */
export function renderNotification(
  db: Database,
  registry: ModuleRegistry,
  recipient: Recipient,
  notification: NotificationToRender,
  locale: Locale,
): Promise<RenderedNotification> {
  const { orgId } = recipient;
  return asRecipient(db, recipient, async (tx) => {
    const kind = kindIn(
      registry,
      await shownModules(tx, registry, orgId),
      notification,
    );
    const [workspace] = notification.workspace
      ? await tx
          .select({
            number: workspaces.number,
            name: workspaces.name,
            archivedAt: workspaces.archivedAt,
          })
          .from(workspaces)
          .where(
            and(
              eq(workspaces.orgId, orgId),
              eq(workspaces.number, notification.workspace.number),
            ),
          )
      : [];
    const [named] = await tx
      .select({ name: organization.name })
      .from(organization)
      .where(eq(organization.orgId, orgId));
    const link = notificationLink(kind, notification);
    return {
      text: notificationText(kind, notification, locale, {
        actor: await memberName(tx, orgId, notification.actorId),
        place: workspace?.name ?? named?.name,
      }),
      note: notificationNote(notification),
      link:
        link !== null && workspace && workspace.archivedAt === null
          ? linkInWorkspace(link, notification.moduleId, workspace.number)
          : link,
    };
  });
}
