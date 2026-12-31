// The pieces the inbox panel and the inbox page share: the unread count's
// badge, a notification's row, and opening one.
import type { Notification } from "@mediaapp/shared";
import { Item, useLocale } from "@mediaapp/ui";
import { useRouteContext, useRouter } from "@tanstack/react-router";
import type { MouseEvent, ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { countLabel } from "./count.ts";
import {
  actorName,
  formatTime,
  formatWhen,
  notificationNote,
  notificationText,
  openNotifications,
} from "./data.ts";
import { notificationLink } from "./kinds.ts";
import { notificationDestination, notificationPlace } from "./workspace.ts";

/**
 * The unread count on the Inbox entry: nothing at 0, "99+" above 99. A new
 * count fades in, and only that; the entry's name says the count to screen
 * readers, so the badge itself is hidden from them.
 */
export function CountBadge(props: { count: number | null }) {
  const label = countLabel(props.count);
  if (label === "") return null;
  return (
    <span
      key={label}
      aria-hidden="true"
      // "99+" in both languages.
      dir="ltr"
      data-slot="count"
      className="pointer-events-none inline-flex block-4.5 min-inline-4.5 animate-in items-center justify-center rounded-full bg-primary px-1 type-label text-primary-foreground tabular-nums ring-2 ring-card duration-base fade-in-0 in-data-current:bg-primary-foreground in-data-current:text-primary in-data-current:ring-primary"
    >
      {label}
    </span>
  );
}

/** "Inbox", with the unread count when there is one: an entry's name. */
export function useInboxName(count: number | null): string {
  const { t } = useTranslation();
  return count !== null && count > 0
    ? t("app.inbox.name.unread", { count })
    : t("app.inbox.title");
}

/**
 * Opens notifications: marks them read, asks for the count again and goes
 * to the link, if there is one. A plain click stays in the app; a click
 * that opens a new tab or window is left to the browser.
 */
export function useOpenNotifications() {
  const { api, unread, switchWorkspace } = useRouteContext({
    from: "__root__",
  });
  const destination = useNotificationDestination();
  const router = useRouter();
  return (
    notifications: readonly Notification[],
    options: { go: boolean; onRead?: (ids: readonly string[]) => void },
  ) => {
    const [newest] = notifications;
    if (!api || !newest) return Promise.resolve();
    const { link, switchTo } = destination(newest);
    return openNotifications({
      api,
      notifications,
      link: options.go ? link : null,
      go: (path) => {
        // The workspace first: the app is built anew for it at `path`.
        if (switchTo !== undefined) switchWorkspace?.(switchTo);
        router.history.push(path);
      },
      onRead: (ids) => {
        options.onRead?.(ids);
        void unread?.refresh();
      },
    });
  };
}

/**
 * Where opening a notification leads, in the workspace it is about when
 * the viewer can open that one (see `notificationDestination`).
 */
function useNotificationDestination() {
  const { notificationKinds, workspaces, workspace } = useRouteContext({
    from: "__root__",
  });
  return (notification: Notification) =>
    notificationDestination({
      link: notificationLink(notificationKinds, notification),
      notification,
      workspaces,
      ...(workspace ? { current: workspace } : {}),
    });
}

/** Whether a click asks the browser for a new tab or window. */
const elsewhere = (event: MouseEvent) =>
  event.button !== 0 ||
  event.metaKey ||
  event.ctrlKey ||
  event.shiftKey ||
  event.altKey;

/** The words of a notification, and when it came. */
export function useNotificationWords(people: ReadonlyMap<string, string>) {
  const { t } = useTranslation();
  const locale = useLocale();
  const { notificationKinds, workspaces } = useRouteContext({
    from: "__root__",
  });
  const destination = useNotificationDestination();
  return {
    text: (notification: Notification) =>
      notificationText(
        t,
        notificationKinds,
        notification,
        actorName(t, people, notification.actorId),
      ),
    note: notificationNote,
    when: (notification: Notification) =>
      formatWhen(locale, notification.createdAt),
    time: (notification: Notification) =>
      formatTime(locale, notification.createdAt),
    link: (notification: Notification) => destination(notification).link,
    /** The workspace it is about, or null when none is named. */
    place: (notification: Notification) =>
      notificationPlace(t, notification, workspaces),
  };
}

/**
 * One notification, or a group of them, as a row: a dot while unread, the
 * line, when it came, and the row's own actions at its end. The whole row
 * opens it.
 */
export function NotificationRow(props: {
  text: string;
  /** What someone wrote with it, under the line; none when null. */
  note: string | null;
  /** When it came, and anything else to say under the line. */
  detail: string;
  /**
   * The workspace it is about, after the detail, where a long name is cut
   * first; none when null.
   */
  place?: string | null;
  unread: boolean;
  link: string | null;
  onOpen: (go: boolean) => void;
  actions?: ReactNode;
}) {
  const { t } = useTranslation();
  const body = (
    <>
      {props.unread ? (
        <span className="sr-only">{t("app.inbox.unread")}</span>
      ) : null}
      <span
        className={`line-clamp-2 text-sm ${props.unread ? "font-semibold" : ""}`}
      >
        {props.text}
      </span>
      {props.note === null ? null : (
        <span
          data-slot="note"
          className="line-clamp-2 text-xs break-words max-lg:type-secondary"
        >
          <bdi dir="auto">{props.note}</bdi>
        </span>
      )}
      <span className="truncate text-xs text-muted-foreground max-lg:type-secondary">
        {props.detail}
        {props.place ? (
          <>
            {t("app.inbox.separator")}
            <bdi dir="auto" data-slot="workspace">
              {props.place}
            </bdi>
          </>
        ) : null}
      </span>
    </>
  );
  // The link covers the row; the actions sit above it.
  const opener =
    "flex min-inline-0 flex-1 flex-col gap-0.5 text-start outline-none after:absolute after:inset-0 after:rounded-[inherit] focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-ring";
  return (
    // The panel's list is limited in height: its rows scroll, not shrink.
    <Item
      role="listitem"
      className="shrink-0"
      data-unread={props.unread ? "" : undefined}
    >
      <span
        aria-hidden="true"
        className={`block-2 inline-2 shrink-0 rounded-full ${props.unread ? "bg-primary" : ""}`}
      />
      {props.link === null ? (
        <button
          type="button"
          className={opener}
          onClick={() => props.onOpen(false)}
        >
          {body}
        </button>
      ) : (
        <a
          href={props.link}
          className={opener}
          onClick={(event) => {
            if (elsewhere(event)) {
              props.onOpen(false);
              return;
            }
            event.preventDefault();
            props.onOpen(true);
          }}
        >
          {body}
        </a>
      )}
      {props.actions ? (
        <div className="relative z-10 flex shrink-0 items-center">
          {props.actions}
        </div>
      ) : null}
    </Item>
  );
}
