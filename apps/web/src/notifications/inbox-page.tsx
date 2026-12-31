// The inbox page, `/inbox` (#92, "The shell entry"): every notification the
// app can show, newest first and grouped by day, "Unread" or "All", each
// marked read or unread, "Mark all as read", and the next page on request.
// A notification's menu also stops notifications about what it is about.
import { type Notification, notificationRoutes } from "@mediaapp/shared";
import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  EmptyState,
  ItemGroup,
  CrossFade,
  PageHeader,
  PageTabs,
  pageTab,
  buttonVariants,
  useLocale,
} from "@mediaapp/ui";
import {
  type ErrorComponentProps,
  Link,
  getRouteApi,
} from "@tanstack/react-router";
import {
  BellOffIcon,
  CheckIcon,
  EllipsisIcon,
  MailIcon,
  SettingsIcon,
} from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { Api } from "../api.ts";
import { errorMessage } from "../explain.ts";
import { Failure } from "../pages/entry.tsx";
import { Failed, Loading } from "../pages/states.tsx";
import {
  type InboxData,
  type InboxFilter,
  dayName,
  groupByDay,
  loadNotifications,
  withNextPage,
} from "./data.ts";
import { useUnreadCount } from "./count.ts";
import {
  NotificationRow,
  useNotificationWords,
  useOpenNotifications,
} from "./parts.tsx";

const route = getRouteApi("/inbox");

/** "Unread" and "All": the address says which. */
function FilterNav() {
  const { t } = useTranslation();
  return (
    <PageTabs aria-label={t("app.inbox.filter")}>
      <Link
        to="/inbox"
        search={{ filter: "unread" }}
        activeOptions={{ includeSearch: true }}
        className={pageTab}
      >
        <span className="truncate">{t("app.inbox.filter.unread")}</span>
      </Link>
      <Link
        to="/inbox"
        search={{}}
        activeOptions={{ includeSearch: true, exact: true }}
        className={pageTab}
      >
        <span className="truncate">{t("app.inbox.filter.all")}</span>
      </Link>
    </PageTabs>
  );
}

/** The page's header, with its actions, then the filter. */
function Header(props: { actions?: ReactNode }) {
  const { t } = useTranslation();
  return (
    <>
      <PageHeader
        title={t("app.inbox.title")}
        description={t("app.inbox.description")}
      >
        {props.actions}
        <Link
          to="/account/notifications"
          className={buttonVariants({ variant: "secondary" })}
        >
          <SettingsIcon aria-hidden="true" />
          {t("app.inbox.settings")}
        </Link>
      </PageHeader>
      <FilterNav />
    </>
  );
}

/** A notification's own actions: read or unread, and stopping them. */
function RowMenu(props: {
  unread: boolean;
  muted: boolean;
  canMute: boolean;
  onRead: (read: boolean) => void;
  onMute: () => void;
}) {
  const { t } = useTranslation();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            variant="ghost"
            size="icon"
            aria-label={t("app.inbox.actions")}
          />
        }
      >
        <EllipsisIcon aria-hidden="true" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-inline-64">
        <DropdownMenuItem onClick={() => props.onRead(props.unread)}>
          {props.unread ? (
            <CheckIcon aria-hidden="true" />
          ) : (
            <MailIcon aria-hidden="true" />
          )}
          {t(props.unread ? "app.inbox.mark_read" : "app.inbox.mark_unread")}
        </DropdownMenuItem>
        {props.canMute ? (
          <DropdownMenuItem disabled={props.muted} onClick={props.onMute}>
            <BellOffIcon aria-hidden="true" />
            {t(props.muted ? "app.inbox.muted" : "app.inbox.mute")}
          </DropdownMenuItem>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * The inbox. `filter` is the one the address gives; `data` the first page,
 * from the route's loader.
 */
export function Inbox(props: {
  data: InboxData;
  filter: InboxFilter;
  api: Api;
  /** The unread count in the shell, when known. */
  unreadCount?: number | null;
  onCountChange?: () => void;
}) {
  const { t } = useTranslation();
  const locale = useLocale();
  const { data, api } = props;
  const words = useNotificationWords(data.people);
  const open = useOpenNotifications();
  // The pages after the first, and the read state changed on this page,
  // until the first page changes.
  const [state, setState] = useState({
    of: data,
    more: [] as Notification[],
    cursor: data.nextCursor,
    read: new Map<string, string | null>(),
    muted: new Set<string>(),
  });
  // The first page whose next page is on its way: under another one, as
  // after the filter changed, nothing is.
  const [loadingFor, setLoadingFor] = useState<InboxData | null>(null);
  const loading = loadingFor === data;
  const shown = useRef(data);
  useEffect(() => {
    shown.current = data;
  }, [data]);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<unknown>(null);
  const [said, setSaid] = useState<string | null>(null);
  if (state.of !== data) {
    setState({
      of: data,
      more: [],
      cursor: data.nextCursor,
      read: new Map(),
      muted: new Set(),
    });
  }
  const seen = new Set(data.notifications.map((n) => n.id));
  const notifications = [
    ...data.notifications,
    ...state.more.filter((n) => !seen.has(n.id)),
  ].map((n) =>
    state.read.has(n.id) ? { ...n, readAt: state.read.get(n.id) ?? null } : n,
  );
  // The count also covers what the page does not show: later pages, and
  // types this app has no words for. "Mark all as read" clears them too.
  const anyUnread =
    (props.unreadCount ?? 0) > 0 ||
    notifications.some((n) => n.readAt === null);

  const setRead = (ids: readonly string[], readAt: string | null) =>
    setState((current) => {
      const read = new Map(current.read);
      for (const id of ids) read.set(id, readAt);
      return { ...current, read };
    });

  const markRead = (notification: Notification, read: boolean) => {
    setFailure(null);
    setSaid(null);
    const before = notification.readAt;
    setRead([notification.id], read ? new Date().toISOString() : null);
    api(notificationRoutes.markRead, {
      body: { ids: [notification.id], read },
    }).then(
      () => props.onCountChange?.(),
      (error: unknown) => {
        setRead([notification.id], before);
        setFailure(error);
      },
    );
  };

  const mute = (groupKey: string) => {
    setFailure(null);
    setSaid(null);
    api(notificationRoutes.addMute, { body: { groupKey } }).then(
      () => {
        setState((current) => ({
          ...current,
          muted: new Set([...current.muted, groupKey]),
        }));
        setSaid(t("app.inbox.muted.said"));
      },
      (error: unknown) => setFailure(error),
    );
  };

  const markAll = (
    <Button
      variant="secondary"
      disabled={!anyUnread || busy}
      aria-busy={busy}
      onClick={() => {
        setBusy(true);
        setFailure(null);
        setSaid(null);
        api(notificationRoutes.markAllRead)
          .then(() => {
            const now = new Date().toISOString();
            setRead(
              notifications.filter((n) => n.readAt === null).map((n) => n.id),
              now,
            );
            props.onCountChange?.();
          })
          .catch((error: unknown) => setFailure(error))
          .finally(() => setBusy(false));
      }}
    >
      <CheckIcon aria-hidden="true" />
      {t("app.inbox.read_all")}
    </Button>
  );

  return (
    <>
      <Header actions={markAll} />
      {failure === null ? null : <Failure>{errorMessage(t, failure)}</Failure>}
      {said === null ? null : (
        <p role="status" className="text-sm text-muted-foreground">
          {said}{" "}
          <Link
            to="/account/notifications"
            className="font-medium text-foreground underline underline-offset-4"
          >
            {t("app.inbox.settings")}
          </Link>
        </p>
      )}
      <CrossFade on={props.filter}>
        {notifications.length === 0 ? (
          <EmptyState
            title={t(
              props.filter === "unread"
                ? "app.inbox.empty.unread.title"
                : "app.inbox.empty.title",
            )}
            description={t(
              props.filter === "unread"
                ? "app.inbox.empty.unread"
                : "app.inbox.empty.all",
            )}
          />
        ) : (
          groupByDay(notifications).map((day) => {
            const name = dayName(t, locale, day.day);
            return (
              <section
                key={day.key}
                aria-label={name}
                className="flex flex-col gap-2"
              >
                <h2 className="ps-1 text-sm font-semibold text-muted-foreground">
                  {name}
                </h2>
                <ItemGroup role="list" aria-label={name}>
                  {day.notifications.map((notification) => {
                    const unread = notification.readAt === null;
                    const { groupKey } = notification;
                    return (
                      <NotificationRow
                        key={notification.id}
                        text={words.text(notification)}
                        note={words.note(notification)}
                        detail={words.time(notification)}
                        place={words.place(notification)}
                        unread={unread}
                        link={words.link(notification)}
                        onOpen={(go) =>
                          void open([notification], {
                            go,
                            onRead: (ids) =>
                              setRead(ids, new Date().toISOString()),
                          })
                        }
                        actions={
                          <RowMenu
                            unread={unread}
                            canMute={groupKey !== null}
                            muted={
                              groupKey !== null && state.muted.has(groupKey)
                            }
                            onRead={(read) => markRead(notification, read)}
                            onMute={() => {
                              if (groupKey !== null) mute(groupKey);
                            }}
                          />
                        }
                      />
                    );
                  })}
                </ItemGroup>
              </section>
            );
          })
        )}
        {state.cursor ? (
          <div>
            <Button
              variant="secondary"
              disabled={loading}
              aria-busy={loading}
              onClick={() => {
                const cursor = state.cursor;
                if (!cursor) return;
                // The list this page belongs to: once the filter changes, its
                // answer, or its failure, is about another list.
                const from = data;
                setLoadingFor(from);
                setFailure(null);
                loadNotifications(api, props.filter, cursor)
                  .then((page) =>
                    setState((current) => withNextPage(current, from, page)),
                  )
                  .catch((error: unknown) => {
                    if (from === shown.current) setFailure(error);
                  })
                  .finally(() =>
                    setLoadingFor((current) =>
                      current === from ? null : current,
                    ),
                  );
              }}
            >
              {t(loading ? "app.loading" : "app.inbox.load_more")}
            </Button>
          </div>
        ) : null}
      </CrossFade>
    </>
  );
}

/** The page at `/inbox`. */
export function InboxPage() {
  const data = route.useLoaderData();
  const search = route.useSearch();
  const { api, unread } = route.useRouteContext();
  const unreadCount = useUnreadCount(unread);
  if (!api) return null;
  return (
    <Inbox
      data={data}
      filter={search.filter ?? "all"}
      api={api}
      unreadCount={unreadCount}
      onCountChange={() => void unread?.refresh()}
    />
  );
}

export function InboxLoading() {
  return (
    <>
      <Header />
      <Loading />
    </>
  );
}

export function InboxFailed({ error }: ErrorComponentProps) {
  return (
    <>
      <Header />
      <Failed error={error} />
    </>
  );
}
