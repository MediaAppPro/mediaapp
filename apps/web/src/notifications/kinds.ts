// The notification types the web app knows (#92): core's, and those the
// enabled modules' web manifests declare. What each says and where it leads
// is declared once, for the server too (#202). A notification of any other
// type, or from a module the app does not have, is shown in the inbox with
// one general line and no link.
import {
  type Bootstrap,
  CORE_NOTIFICATION_KINDS,
  CORE_SENDER,
  type Notification,
  type NotificationKind,
  notificationLink as linkOf,
} from "@mediaapp/shared";
import type { WebModule } from "@mediaapp/ui";

/** A type the app can show, by its full key `<module-id>.<type>`. */
export interface KnownKind {
  moduleId: string;
  /** The type within its module: `task_assigned`. */
  type: string;
  kind: NotificationKind;
}

export type NotificationKinds = ReadonlyMap<string, KnownKind>;

/**
 * Where the messages about a sender are, such as the labels of its types on
 * the settings pages: a module's in its own namespace under its id, core's
 * in the app's under `app.core`.
 */
export function messagesOf(moduleId: string): { ns: string; prefix: string } {
  return moduleId === CORE_SENDER
    ? { ns: "app", prefix: "app.core" }
    : { ns: moduleId, prefix: moduleId };
}

/** The types of core and of the enabled modules, by full key. */
export function notificationKindsFor(
  modules: readonly WebModule[],
  bootstrap: Pick<Bootstrap, "modules">,
): Map<string, KnownKind> {
  const enabled = new Set(bootstrap.modules);
  return new Map(
    [
      { id: CORE_SENDER, notifications: CORE_NOTIFICATION_KINDS },
      ...modules.filter((module) => enabled.has(module.id)),
    ].flatMap((module) =>
      Object.entries(module.notifications ?? {}).map(
        ([type, kind]) =>
          [`${module.id}.${type}`, { moduleId: module.id, type, kind }] as [
            string,
            KnownKind,
          ],
      ),
    ),
  );
}

/** The kind of a notification the app can show, or undefined. */
export function kindOf(
  kinds: NotificationKinds,
  notification: Pick<Notification, "type" | "moduleId">,
): KnownKind | undefined {
  const known = kinds.get(notification.type);
  return known?.moduleId === notification.moduleId ? known : undefined;
}

/** Only the notifications of types the app knows, in their order. */
export function shownNotifications<T extends Notification>(
  kinds: NotificationKinds,
  notifications: readonly T[],
): T[] {
  return notifications.filter(
    (notification) => kindOf(kinds, notification) !== undefined,
  );
}

/** The app path a notification opens, or null for none. */
export function notificationLink(
  kinds: NotificationKinds,
  notification: Notification,
): string | null {
  return linkOf(kindOf(kinds, notification)?.kind, notification);
}
