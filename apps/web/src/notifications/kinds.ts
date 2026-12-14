// The notification types the web app knows (#92): those the enabled modules'
// web manifests declare. A notification of any other type, or from a module
// the app does not have, is shown in the inbox with one generic line and no
// link: the app has no words and no link for it.
import type { Bootstrap, Notification } from "@mediaapp/shared";
import type { NotificationKind, WebModule } from "@mediaapp/ui";

/** A type the app can show, by its full key `<module-id>.<type>`. */
export interface KnownKind {
  moduleId: string;
  /** The type within its module: `task_assigned`. */
  type: string;
  kind: NotificationKind;
}

export type NotificationKinds = ReadonlyMap<string, KnownKind>;

/** The types of the enabled modules, by full key. */
export function notificationKindsFor(
  modules: readonly WebModule[],
  bootstrap: Pick<Bootstrap, "modules">,
): Map<string, KnownKind> {
  const enabled = new Set(bootstrap.modules);
  return new Map(
    modules
      .filter((module) => enabled.has(module.id))
      .flatMap((module) =>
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

/**
 * The app path a notification opens, or null. A path that is not the app's
 * own (another site, `//host`) is not followed, and neither is a link the
 * module could not build from what was sent.
 */
export function notificationLink(
  kinds: NotificationKinds,
  notification: Notification,
): string | null {
  const known = kindOf(kinds, notification);
  if (!known) return null;
  let path: unknown;
  try {
    path = known.kind.to(
      notification.target?.params ?? {},
      notification.target?.route,
    );
  } catch {
    return null;
  }
  if (typeof path !== "string" || !/^\/(?![/\\])/.test(path)) return null;
  return path;
}
