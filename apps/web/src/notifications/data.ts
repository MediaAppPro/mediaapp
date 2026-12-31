// What the inbox panel, the inbox page and the settings page read, and how
// they group it (#92). The server sends codes and values; the words come
// from the sending module's messages.
import { type Notification, notificationRoutes } from "@mediaapp/shared";
import { dateTimeFormat, formatDay } from "@mediaapp/ui";
import type { TFunction } from "i18next";
import type { Api } from "../api.ts";
import { loadPeople } from "../items/data.ts";
import {
  CORE_SENDER,
  type NotificationKinds,
  kindOf,
  messagesOf,
} from "./kinds.ts";

/** How many notifications the panel shows, before they are grouped. */
export const PANEL_LIMIT = 30;
/** How many notifications a page of the inbox holds. */
export const PAGE_LIMIT = 30;

export type InboxFilter = "unread" | "all";

/** `?filter=` of the inbox page: "all" unless it says "unread". */
export function parseInboxSearch(search: Record<string, unknown>): {
  filter?: "unread";
} {
  return search["filter"] === "unread" ? { filter: "unread" } : {};
}

/** A page of the inbox, with the names of who caused each notification. */
export interface InboxData {
  notifications: Notification[];
  nextCursor: string | null;
  /**
   * Members' names, by user id. Someone who has left since is "a member".
   */
  people: ReadonlyMap<string, string>;
}

/**
 * One page of notifications, newest first. Every row the server sends is
 * kept, whatever its type, so the unread count never counts a row the inbox
 * does not show; a type the app does not know gets one generic line.
 */
export async function loadNotifications(
  api: Api,
  filter: InboxFilter,
  cursor?: string,
): Promise<Pick<InboxData, "notifications" | "nextCursor">> {
  const page = await api(notificationRoutes.listNotifications, {
    query: { filter, limit: PAGE_LIMIT, ...(cursor ? { cursor } : {}) },
  });
  return {
    notifications: page.notifications,
    nextCursor: page.nextCursor,
  };
}

export async function loadInbox(
  api: Api,
  filter: InboxFilter,
  limit = PAGE_LIMIT,
): Promise<InboxData> {
  const [page, people] = await Promise.all([
    api(notificationRoutes.listNotifications, { query: { filter, limit } }),
    loadPeople(api),
  ]);
  return {
    notifications: page.notifications,
    nextCursor: page.nextCursor,
    people,
  };
}

/**
 * "Mark all as read" went through `at`, when the latest load asked for was
 * number `through`.
 */
export interface ReadAll {
  at: string;
  through: number;
}

/**
 * The panel's answer to load number `asked`. One asked for before "Mark all
 * as read" went through may predate it on the server: what came before it
 * is shown read. One asked for after is the server's word, a notification
 * marked unread again included.
 */
export function withReadAll(
  data: InboxData,
  asked: number,
  readAll: ReadAll | null,
): InboxData {
  if (readAll === null || asked > readAll.through) return data;
  const { at } = readAll;
  return {
    ...data,
    notifications: data.notifications.map((notification) =>
      notification.readAt === null && notification.createdAt <= at
        ? { ...notification, readAt: at }
        : notification,
    ),
  };
}

/**
 * The inbox page's next page, added to its list. A page asked for under
 * another first page (`from`), as before the filter changed, is dropped:
 * its notifications and cursor belong to that list.
 */
export function withNextPage<
  S extends { of: unknown; more: Notification[]; cursor: string | null },
>(
  current: S,
  from: unknown,
  page: Pick<InboxData, "notifications" | "nextCursor">,
): S {
  if (current.of !== from) return current;
  return {
    ...current,
    more: [...current.more, ...page.notifications],
    cursor: page.nextCursor,
  };
}

/** Notifications about one object: the newest first. */
export interface NotificationGroup {
  key: string;
  notifications: [Notification, ...Notification[]];
  unread: boolean;
}

/**
 * Groups notifications about the same object (`groupKey`, from the same
 * module) into one, at the place of its newest. One without a key is a group of its own.
 */
export function groupByObject(
  notifications: readonly Notification[],
): NotificationGroup[] {
  const groups = new Map<string, NotificationGroup>();
  for (const notification of notifications) {
    // Two modules may use the same key for different things.
    const key =
      notification.groupKey === null
        ? `id:${notification.id}`
        : `group:${notification.moduleId}:${notification.groupKey}`;
    const group = groups.get(key);
    const unread = notification.readAt === null;
    if (group) {
      group.notifications.push(notification);
      group.unread ||= unread;
    } else {
      groups.set(key, { key, notifications: [notification], unread });
    }
  }
  return [...groups.values()];
}

/** The local calendar day of a moment, as `2026-12-13`. */
function dayKey(moment: Date): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${moment.getFullYear()}-${pad(moment.getMonth() + 1)}-${pad(moment.getDate())}`;
}

/** Notifications of one local day, newest first. */
export interface NotificationDay {
  key: string;
  day: Date;
  notifications: Notification[];
}

/** Groups notifications, newest first, by the local day they came. */
export function groupByDay(
  notifications: readonly Notification[],
): NotificationDay[] {
  const days = new Map<string, NotificationDay>();
  for (const notification of notifications) {
    const day = new Date(notification.createdAt);
    const key = dayKey(day);
    const entry = days.get(key);
    if (entry) entry.notifications.push(notification);
    else days.set(key, { key, day, notifications: [notification] });
  }
  return [...days.values()];
}

/** "Today", "Yesterday", or the day in full. */
export function dayName(
  t: TFunction,
  locale: string,
  day: Date,
  now: Date = new Date(),
): string {
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (dayKey(day) === dayKey(now)) return t("app.inbox.today");
  if (dayKey(day) === dayKey(yesterday)) return t("app.inbox.yesterday");
  return formatDay(locale === "ar" ? "ar" : "en", day);
}

/** The time of day a notification came. */
export function formatTime(locale: string, moment: string): string {
  return dateTimeFormat(locale, { timeStyle: "short" }).format(
    new Date(moment),
  );
}

/** When a notification came: the time today, the day before that. */
export function formatWhen(
  locale: string,
  moment: string,
  now: Date = new Date(),
): string {
  const at = new Date(moment);
  return dayKey(at) === dayKey(now)
    ? dateTimeFormat(locale, { timeStyle: "short" }).format(at)
    : dateTimeFormat(locale, { month: "short", day: "numeric" }).format(at);
}

/**
 * Who caused a notification, as the line names them. The actor is never
 * the reader: core leaves the user who caused it out of the recipients.
 */
export function actorName(
  t: TFunction,
  people: ReadonlyMap<string, string>,
  actorId: string | null,
): string {
  if (actorId === null) return t("app.inbox.actor.none");
  return people.get(actorId) ?? t("app.inbox.actor.member");
}

/**
 * Text someone wrote, set apart from the sentence around it, so that an
 * Arabic title in an English line, or the other way round, keeps its own
 * direction and does not reorder the words next to it.
 */
const isolate = (text: string) => `\u2068${text}\u2069`;

/**
 * The line of a notification, from its module's messages: the type's
 * message with the notification's values and `actor`. A value that is not
 * text or a number is left out; `count` chooses the plural form.
 */
export function notificationText(
  t: TFunction,
  kinds: NotificationKinds,
  notification: Notification,
  actor: string,
): string {
  const known = kindOf(kinds, notification);
  // A type no enabled web module declares: the app has no words for it.
  if (!known) return t("app.inbox.unknown");
  const values: Record<string, string | number> = {};
  for (const [name, value] of Object.entries(notification.params)) {
    if (typeof value === "string") values[name] = isolate(value);
    else if (typeof value === "number") values[name] = value;
  }
  const { count, state, stepName } = notification.params;
  // Core's own have a message for each way a workflow ended, and one that
  // names the step where it has a name of its own.
  const context =
    typeof state === "string"
      ? state
      : typeof stepName === "string"
        ? "named"
        : undefined;
  const { ns, prefix } = messagesOf(known.moduleId);
  return t(`${prefix}.notifications.${known.type}`, {
    ns,
    replace: { ...values, actor: isolate(actor) },
    ...(typeof count === "number" ? { count } : {}),
    ...(known.moduleId === CORE_SENDER && context !== undefined
      ? { context }
      : {}),
  });
}

/**
 * What the person who caused one of core's own notifications wrote with it:
 * the note of a return, or the reason for an exception or an end. As plain
 * text, apart from the line, which a long title can fill.
 */
export function notificationNote(notification: Notification): string | null {
  const { note } = notification.params;
  return notification.moduleId === CORE_SENDER && typeof note === "string"
    ? note
    : null;
}

/**
 * Opens notifications: marks the unread ones read and goes to the link.
 * It goes at once; the count is asked for again once the server has the
 * change. Resolves when the marking is done, whether or not it went
 * through.
 */
export async function openNotifications(options: {
  api: Api;
  notifications: readonly Notification[];
  link: string | null;
  go: (path: string) => void;
  onRead?: (ids: readonly string[]) => void;
}): Promise<void> {
  const ids = options.notifications
    .filter((notification) => notification.readAt === null)
    .map((notification) => notification.id)
    .slice(0, PAGE_LIMIT);
  const marking =
    ids.length === 0
      ? Promise.resolve()
      : options.api(notificationRoutes.markRead, { body: { ids, read: true } });
  if (options.link !== null) options.go(options.link);
  await marking.then(
    () => options.onRead?.(ids),
    () => {},
  );
}
