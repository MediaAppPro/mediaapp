// The Inbox entry of the desktop rail (#92, "The shell entry"): a round
// button with the unread count, above the navigation. It opens a panel
// beside the rail with the latest notifications grouped by what they are
// about, "Mark all as read", and the ways to the inbox page and to the
// settings. Below 1024px the bottom bar's Inbox entry opens the page.
import { notificationRoutes } from "@mediaapp/shared";
import {
  Button,
  ItemGroup,
  Popover,
  PopoverContent,
  PopoverTitle,
  PopoverTrigger,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
  buttonVariants,
} from "@mediaapp/ui";
import { Link, useRouteContext } from "@tanstack/react-router";
import { InboxIcon } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { errorMessage } from "../explain.ts";
import { Failure } from "../pages/entry.tsx";
import {
  type InboxData,
  PANEL_LIMIT,
  groupByObject,
  loadInbox,
} from "./data.ts";
import {
  CountBadge,
  NotificationRow,
  useInboxName,
  useNotificationWords,
  useOpenNotifications,
} from "./parts.tsx";

/** What the panel shows: on its way, there, or why it is not. */
type Shown =
  | { status: "loading" }
  | { status: "ready"; data: InboxData }
  | { status: "failed"; error: unknown };

/** The panel's list: one row per object, the newest first. */
function PanelList(props: {
  data: InboxData;
  onOpened: () => void;
  onRead: (ids: readonly string[]) => void;
}) {
  const { t } = useTranslation();
  const words = useNotificationWords(props.data.people);
  const open = useOpenNotifications();
  const groups = groupByObject(props.data.notifications);
  if (groups.length === 0) {
    return (
      <p className="px-1 py-4 text-sm text-muted-foreground">
        {t("app.inbox.empty.all")}
      </p>
    );
  }
  return (
    <ItemGroup
      role="list"
      aria-label={t("app.inbox.latest")}
      className="-mx-2 max-block-[min(28rem,60dvb)] overflow-y-auto"
    >
      {groups.map((group) => {
        const [newest] = group.notifications;
        const more = group.notifications.length - 1;
        const detail = [
          words.when(newest),
          more > 0 ? t("app.inbox.more", { count: more }) : null,
        ]
          .filter(Boolean)
          .join(t("app.inbox.separator"));
        return (
          <NotificationRow
            key={group.key}
            text={words.text(newest)}
            detail={detail}
            unread={group.unread}
            link={words.link(newest)}
            onOpen={(go) => {
              void open(group.notifications, { go, onRead: props.onRead });
              if (go) props.onOpened();
            }}
          />
        );
      })}
    </ItemGroup>
  );
}

export function InboxButton(props: { count: number | null }) {
  const { t } = useTranslation();
  const { api, notificationKinds, role, unread } = useRouteContext({
    from: "__root__",
  });
  const [open, setOpen] = useState(false);
  const [shown, setShown] = useState<Shown>({ status: "loading" });
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<unknown>(null);
  const name = useInboxName(props.count);

  const load = () => {
    if (!api) {
      // No session, as on the preview page: nothing to show.
      setShown({
        status: "ready",
        data: { notifications: [], nextCursor: null, people: new Map() },
      });
      return;
    }
    setShown({ status: "loading" });
    loadInbox(api, notificationKinds, role, "all", PANEL_LIMIT).then(
      (data) => setShown({ status: "ready", data }),
      (error: unknown) => setShown({ status: "failed", error }),
    );
  };
  // Marked read here or by opening: the rows say so at once.
  const markRead = (ids: readonly string[] | "all") => {
    setShown((current) => {
      if (current.status !== "ready") return current;
      const now = new Date().toISOString();
      return {
        status: "ready",
        data: {
          ...current.data,
          notifications: current.data.notifications.map((notification) =>
            ids === "all" || ids.includes(notification.id)
              ? { ...notification, readAt: notification.readAt ?? now }
              : notification,
          ),
        },
      };
    });
  };
  const anyUnread =
    shown.status === "ready" &&
    shown.data.notifications.some(
      (notification) => notification.readAt === null,
    );

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) {
          setFailure(null);
          load();
        }
      }}
    >
      <Tooltip>
        <TooltipTrigger
          render={
            <PopoverTrigger
              data-inbox-trigger=""
              render={
                <Button
                  variant="secondary"
                  size="icon"
                  aria-label={name}
                  className="relative"
                />
              }
            />
          }
        >
          <InboxIcon aria-hidden="true" />
          <span className="absolute -inset-be-0.5 -inset-e-0.5">
            <CountBadge count={props.count} />
          </span>
        </TooltipTrigger>
        <TooltipContent side="inline-end">
          {t("app.inbox.title")}
        </TooltipContent>
      </Tooltip>
      <PopoverContent
        side="inline-end"
        align="start"
        sideOffset={12}
        className="inline-[min(24rem,calc(100vi-7rem))] gap-3"
      >
        <div className="flex items-center justify-between gap-3">
          <PopoverTitle className="text-base">
            {t("app.inbox.title")}
          </PopoverTitle>
          <Button
            variant="ghost"
            disabled={!anyUnread || busy}
            aria-busy={busy}
            className="-me-2"
            onClick={() => {
              if (!api) return;
              setBusy(true);
              setFailure(null);
              api(notificationRoutes.markAllRead)
                .then(() => {
                  markRead("all");
                  void unread?.refresh();
                })
                .catch((error: unknown) => setFailure(error))
                .finally(() => setBusy(false));
            }}
          >
            {t("app.inbox.read_all")}
          </Button>
        </div>
        {failure === null ? null : (
          <Failure>{errorMessage(t, failure)}</Failure>
        )}
        {shown.status === "loading" ? (
          <p role="status" className="px-1 py-4 text-sm text-muted-foreground">
            {t("app.loading")}
          </p>
        ) : shown.status === "failed" ? (
          <>
            <Failure>{errorMessage(t, shown.error)}</Failure>
            <div>
              <Button variant="secondary" onClick={load}>
                {t("app.retry")}
              </Button>
            </div>
          </>
        ) : (
          <PanelList
            data={shown.data}
            onOpened={() => setOpen(false)}
            onRead={markRead}
          />
        )}
        <div className="flex flex-wrap items-center gap-2 border-bs pbs-3">
          <Link
            to="/inbox"
            className={buttonVariants({ variant: "secondary" })}
            onClick={() => setOpen(false)}
          >
            {t("app.inbox.open")}
          </Link>
          <Link
            to="/account/notifications"
            className={buttonVariants({ variant: "ghost" })}
            onClick={() => setOpen(false)}
          >
            {t("app.inbox.settings")}
          </Link>
        </div>
      </PopoverContent>
    </Popover>
  );
}
