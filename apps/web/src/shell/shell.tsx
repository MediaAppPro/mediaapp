import type { Role, SessionUser } from "@mediaapp/shared";
import {
  Button,
  Entrance,
  Logo,
  SlidingIndicator,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
  enterStyle,
  useSmallScreen,
} from "@mediaapp/ui";
import { Link, Outlet, useLocation } from "@tanstack/react-router";
import {
  BugIcon,
  HouseIcon,
  LayersIcon,
  MessageSquareIcon,
  SettingsIcon,
} from "lucide-react";
import { isAdmin } from "../module-admin.ts";
import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import type { NavigationItem } from "../navigation.ts";
import { type UnreadCount, useUnreadCount } from "../notifications/count.ts";
import { InboxButton } from "../notifications/panel.tsx";
import { AccountMenu } from "./account-menu.tsx";
import { BottomBar } from "./bottom-bar.tsx";
import { ReportDialog, type ReportKind } from "./feedback.tsx";
import { RailSwitcher } from "./workspace-switcher.tsx";

const railItem =
  "flex block-12 inline-12 items-center justify-center rounded-full text-sm font-semibold text-muted-foreground transition-[color,scale] duration-base ease-out hover:text-foreground active:scale-92 aria-[current=page]:text-primary-foreground";

/** One destination in the rail: an icon, named by a tooltip and a label. */
function RailLink(props: {
  to: string;
  label: string;
  exact?: boolean;
  /**
   * The part of the app the destination opens, when that is more than the
   * page it links to: the entry is marked on every page under this path.
   */
  section?: string;
  children: ReactNode;
}) {
  const pathname = useLocation({ select: (location) => location.pathname });
  const { section } = props;
  const inSection =
    section !== undefined &&
    (pathname === section || pathname.startsWith(`${section}/`));
  return (
    <li>
      <Tooltip>
        <TooltipTrigger
          render={
            <Link
              // Module paths are not in the route types (see router.tsx).
              to={props.to as never}
              activeOptions={{ exact: props.exact ?? false }}
              aria-label={props.label}
              {...(inSection ? { "aria-current": "page" } : {})}
              className={railItem}
            />
          }
        >
          {props.children}
        </TooltipTrigger>
        <TooltipContent side="inline-end">{props.label}</TooltipContent>
      </Tooltip>
    </li>
  );
}

/** A round button at the end of the rail. */
function RailButton(props: {
  label: string;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            variant="secondary"
            size="icon"
            aria-label={props.label}
            onClick={props.onClick}
          />
        }
      >
        {props.children}
      </TooltipTrigger>
      <TooltipContent side="inline-end">{props.label}</TooltipContent>
    </Tooltip>
  );
}

/**
 * The icon rail: the logo and the workspace switcher, the Inbox with its unread count, the navigation
 * with the sliding indicator on the current page, and the bug report,
 * feedback and account buttons.
 */
function Rail(props: {
  navigation: readonly NavigationItem[];
  role: Role;
  items: boolean;
  unreadCount: number | null;
  user?: SessionUser;
  onSignOut?: () => Promise<void>;
  onReport: (kind: ReportKind) => void;
}) {
  const { t } = useTranslation();
  return (
    <aside
      className="sticky inset-bs-3 flex block-[calc(100dvb-1.5rem)] inline-18 shrink-0 enter-rise flex-col items-center justify-between gap-4 self-start py-2"
      style={enterStyle(0)}
    >
      <div className="flex shrink-0 flex-col items-center gap-2">
        <Link
          to="/"
          aria-label={t("app.name")}
          className="flex block-12 inline-12 shrink-0 items-center justify-center rounded-xl bg-primary text-primary-foreground transition-[scale] duration-fast ease-out active:scale-95"
        >
          <Logo />
        </Link>
        <RailSwitcher />
      </div>
      <div className="flex min-block-0 flex-col items-center gap-3">
        <InboxButton count={props.unreadCount} />
        <nav
          aria-label={t("app.nav.label")}
          className="min-block-0 overflow-y-auto rounded-full [scrollbar-width:none]"
        >
          <ul className="relative isolate flex flex-col gap-1 rounded-full bg-card p-1.5 inset-shadow-rim">
            <RailLink to="/" exact label={t("app.nav.home")}>
              <HouseIcon aria-hidden="true" className="block-5.5 inline-5.5" />
            </RailLink>
            {props.items ? (
              // Core's own entry, after Home (#91). The list's views, the item
              // pages and the programme pages are all under it.
              <RailLink to="/items" label={t("app.nav.items")}>
                <LayersIcon
                  aria-hidden="true"
                  className="block-5.5 inline-5.5"
                />
              </RailLink>
            ) : null}
            {props.navigation.map((item) => {
              const label = t(item.key, { ns: item.moduleId });
              return (
                <RailLink key={item.key} to={item.path} label={label}>
                  {item.icon ? (
                    <item.icon
                      aria-hidden="true"
                      className="block-5.5 inline-5.5"
                    />
                  ) : (
                    // No icon in the manifest: the label's first letter.
                    <span aria-hidden="true">{Array.from(label)[0]}</span>
                  )}
                </RailLink>
              );
            })}
            {isAdmin(props.role) ? (
              // The settings' first page, not `/settings`, which only sends
              // there: a press adds no entry to the history of its own.
              <RailLink
                to="/settings/members"
                section="/settings"
                label={t("app.nav.settings")}
              >
                <SettingsIcon
                  aria-hidden="true"
                  className="block-5.5 inline-5.5"
                />
              </RailLink>
            ) : null}
            <SlidingIndicator className="rounded-full bg-primary" />
          </ul>
        </nav>
      </div>
      <div className="flex shrink-0 flex-col items-center gap-2">
        <RailButton
          label={t("app.report.bug")}
          onClick={() => props.onReport("bug")}
        >
          <BugIcon />
        </RailButton>
        <RailButton
          label={t("app.report.feedback")}
          onClick={() => props.onReport("feedback")}
        >
          <MessageSquareIcon />
        </RailButton>
        <AccountMenu
          role={props.role}
          onReport={props.onReport}
          {...(props.user ? { user: props.user } : {})}
          {...(props.onSignOut ? { onSignOut: props.onSignOut } : {})}
        />
      </div>
    </aside>
  );
}

/**
 * The frame around every page: the rail on the shell colour and the sheet
 * the page renders on. A page starts with a `PageHeader`.
 *
 * Below 1024px the page sits on the shell colour itself, 16px from the
 * edges and at most 720px wide, and the bottom bar takes the rail's place
 * (ui-direction-f-small-screens.md, section 2). `data-surface="shell"` tells
 * the shared components that they are on the shell colour, not the sheet.
 */
export function Shell(props: {
  navigation: readonly NavigationItem[];
  role: Role;
  /** Whether the user reads items: the "Items" entry. */
  items: boolean;
  /** The unread count. Absent where there is no session. */
  unread?: UnreadCount;
  user?: SessionUser;
  onSignOut?: () => Promise<void>;
}) {
  const [report, setReport] = useState<ReportKind | null>(null);
  const small = useSmallScreen();
  const unreadCount = useUnreadCount(props.unread);
  const account = {
    ...(props.user ? { user: props.user } : {}),
    ...(props.onSignOut ? { onSignOut: props.onSignOut } : {}),
  };
  // One tree for both layouts, with the page in the same place, so a tablet
  // turned across 1024px keeps the page and what was typed in it.
  return (
    <Entrance
      className={small ? "min-block-dvh" : "flex min-block-screen gap-3 p-3"}
    >
      {small ? null : (
        <Rail
          navigation={props.navigation}
          role={props.role}
          items={props.items}
          unreadCount={unreadCount}
          onReport={setReport}
          {...account}
        />
      )}
      <main
        {...(small ? { "data-surface": "shell" } : {})}
        className={
          small
            ? "mx-auto flex max-inline-180 enter-rise flex-col gap-3.5 px-4 pbs-3.5 pbe-[calc(7.5rem+env(safe-area-inset-bottom))]"
            : "flex min-inline-0 flex-1 enter-rise flex-col gap-4 rounded-3xl bg-card px-6 pbs-5 pbe-6 inset-shadow-rim"
        }
        style={enterStyle(small ? 0 : 1)}
      >
        <Outlet />
      </main>
      {small ? (
        <BottomBar
          navigation={props.navigation}
          role={props.role}
          items={props.items}
          unreadCount={unreadCount}
          {...account}
        />
      ) : (
        <ReportDialog kind={report} onClose={() => setReport(null)} />
      )}
    </Entrance>
  );
}
