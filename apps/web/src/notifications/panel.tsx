// The Inbox entry of the desktop rail (#92, "The shell entry"): a round
// button with the unread count, just above the account's (#151). It opens a
// panel beside the rail with the latest notifications grouped by what they
// are about, "Mark all as read", and the ways to the inbox page and, as a
// gear, to the settings. Below 1024px the bottom bar's Inbox entry opens the
// page.
import { notificationRoutes } from "@mediaapp/shared";
import {
  Button,
  ItemGroup,
  Popover,
  PopoverContent,
  PopoverTitle,
  PopoverTrigger,
  buttonVariants,
} from "@mediaapp/ui";
import { Link, useRouteContext } from "@tanstack/react-router";
import { InboxIcon, SettingsIcon } from "lucide-react";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { errorMessage } from "../explain.ts";
import { Failure } from "../pages/entry.tsx";
import { RailCard } from "../shell/rail-card.tsx";
import { RailCardTrigger } from "../shell/rail-trigger.tsx";
import {
  type InboxData,
  PANEL_LIMIT,
  type ReadAll,
  groupByObject,
  loadInbox,
  withReadAll,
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
            note={words.note(newest)}
            detail={detail}
            place={words.place(newest)}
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
  const { api, unread } = useRouteContext({
    from: "__root__",
  });
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLSpanElement>(null);
  const [shown, setShown] = useState<Shown>({ status: "loading" });
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<unknown>(null);
  const name = useInboxName(props.count);
  const asking = useRef(0);
  // When "Mark all as read" went through, and the loads asked for by then:
  // their answers still show those notifications read. Later ones do not.
  const readAll = useRef<ReadAll | null>(null);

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
    // Only the latest question's answer is shown: an older one that comes
    // late would undo what was marked read since.
    const asked = ++asking.current;
    loadInbox(api, "all", PANEL_LIMIT).then(
      (data) => {
        if (asked !== asking.current) return;
        setShown({
          status: "ready",
          data: withReadAll(data, asked, readAll.current),
        });
      },
      (error: unknown) => {
        if (asked === asking.current) setShown({ status: "failed", error });
      },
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
  // The count also covers what the panel does not show: older ones, and
  // types this app has no words for. "Mark all as read" clears them too.
  const anyUnread =
    (props.count ?? 0) > 0 ||
    (shown.status === "ready" &&
      shown.data.notifications.some(
        (notification) => notification.readAt === null,
      ));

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
      <RailCardTrigger
        open={open}
        anchor={anchor}
        card={
          <RailCard
            icon={<InboxIcon />}
            title={t("app.inbox.title")}
            description={t("app.inbox.description")}
          />
        }
        render={
          <PopoverTrigger
            data-inbox-trigger=""
            render={
              <Button
                variant="secondary"
                size="icon"
                aria-label={name}
                aria-description={t("app.inbox.description")}
                className="relative"
              />
            }
          />
        }
      >
        <InboxIcon aria-hidden="true" />
        <span className="absolute -inset-bs-1.5 -inset-e-1.5">
          <CountBadge count={props.count} />
        </span>
      </RailCardTrigger>
      <PopoverContent
        side="inline-end"
        align="end"
        anchor={anchor}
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
                  readAll.current = {
                    at: new Date().toISOString(),
                    through: asking.current,
                  };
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
        <div className="flex items-center justify-between gap-2 border-bs pbs-3">
          <Link
            to="/inbox"
            className={buttonVariants({ variant: "secondary" })}
            onClick={() => setOpen(false)}
          >
            {t("app.inbox.open")}
          </Link>
          <Link
            to="/account/notifications"
            aria-label={t("app.inbox.settings")}
            className={buttonVariants({ variant: "secondary", size: "icon" })}
            onClick={() => setOpen(false)}
          >
            <SettingsIcon aria-hidden="true" />
          </Link>
        </div>
      </PopoverContent>
    </Popover>
  );
}
