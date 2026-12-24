import type { Role, SessionUser } from "@mediaapp/shared";
import {
  Entrance,
  Logo,
  SlidingIndicator,
  HoverCard,
  HoverCardTrigger,
  enterStyle,
  useSmallScreen,
} from "@mediaapp/ui";
import { Link, useLocation } from "@tanstack/react-router";
import { HouseIcon, LayersIcon, SettingsIcon } from "lucide-react";
import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import type { NavigationItem } from "../navigation.ts";
import { type UnreadCount, useUnreadCount } from "../notifications/count.ts";
import { InboxButton } from "../notifications/panel.tsx";
import { settingsHome, useSettingsTabs } from "../settings-tabs.ts";
import { type Updates, useUpdate } from "../updates.ts";
import { AccountMenu } from "./account-menu.tsx";
import { BottomBar } from "./bottom-bar.tsx";
import { PageFrame } from "./page-frame.tsx";
import { RailCard } from "./rail-card.tsx";
import { UpdateButton } from "./update-button.tsx";
import { ReportDialog, type ReportKind } from "./feedback.tsx";
import { RailSwitcher } from "./workspace-switcher.tsx";

const railItem =
  "flex block-12 inline-12 items-center justify-center rounded-full text-sm font-semibold text-muted-foreground transition-[color,scale] duration-base ease-out hover:text-foreground active:scale-92 aria-[current=page]:text-primary-foreground";

/** One destination in the rail: an icon, and a card that says what it is. */
function RailLink(props: {
  to: string;
  label: string;
  /** One line on what it is for; a module may give none. */
  description?: string | undefined;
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
      <HoverCard>
        <HoverCardTrigger
          render={
            <Link
              // Module paths are not in the route types (see router.tsx).
              to={props.to as never}
              activeOptions={{ exact: props.exact ?? false }}
              aria-label={props.label}
              aria-description={props.description}
              {...(inSection ? { "aria-current": "page" } : {})}
              className={railItem}
            />
          }
        >
          {props.children}
        </HoverCardTrigger>
        <RailCard
          icon={props.children}
          title={props.label}
          description={props.description}
        />
      </HoverCard>
    </li>
  );
}

/**
 * The icon rail: the logo and the workspace switcher, the navigation with
 * the sliding indicator on the current page, and at its end what is the
 * person's own: the inbox with its unread count, and the account menu, which
 * has the bug report and feedback entries. The update button is above them
 * while the server runs another build (#49).
 */
function Rail(props: {
  navigation: readonly NavigationItem[];
  role: Role;
  items: boolean;
  unreadCount: number | null;
  user?: SessionUser;
  onSignOut?: () => Promise<void>;
  onReport: (kind: ReportKind) => void;
  /** Loads the newer app; null while there is none. */
  onUpdate: (() => void) | null;
}) {
  const { t } = useTranslation();
  const settings = settingsHome(props.role, useSettingsTabs());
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
        <nav
          aria-label={t("app.nav.label")}
          className="min-block-0 overflow-y-auto rounded-full [scrollbar-width:none]"
        >
          <ul className="relative isolate flex flex-col gap-1 rounded-full bg-card p-1.5 inset-shadow-rim">
            <RailLink
              to="/"
              exact
              label={t("app.nav.home")}
              description={t("app.nav.home.description")}
            >
              <HouseIcon aria-hidden="true" className="block-5.5 inline-5.5" />
            </RailLink>
            {props.items ? (
              // Core's own entry, after Home (#91). The list's views, the item
              // pages and the programme pages are all under it.
              <RailLink
                to="/items"
                label={t("app.nav.items")}
                description={t("app.items.description")}
              >
                <LayersIcon
                  aria-hidden="true"
                  className="block-5.5 inline-5.5"
                />
              </RailLink>
            ) : null}
            {props.navigation.map((item) => {
              const label = t(item.key, { ns: item.moduleId });
              return (
                <RailLink
                  key={item.key}
                  to={item.path}
                  label={label}
                  description={
                    item.description &&
                    t(item.description, { ns: item.moduleId })
                  }
                >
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
            {settings ? (
              // A page of the settings, not `/settings`, which only sends
              // there: a press adds no entry to the history of its own.
              <RailLink
                to={settings}
                section="/settings"
                label={t("app.nav.settings")}
                description={t("app.nav.settings.description")}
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
        {props.onUpdate ? <UpdateButton onUpdate={props.onUpdate} /> : null}
        <InboxButton count={props.unreadCount} />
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
  /** Whether a newer app is ready. Absent where there is no session. */
  updates?: Updates;
  user?: SessionUser;
  onSignOut?: () => Promise<void>;
}) {
  const { t } = useTranslation();
  const [report, setReport] = useState<ReportKind | null>(null);
  const small = useSmallScreen();
  const unreadCount = useUnreadCount(props.unread);
  const onUpdate = useUpdate(props.updates);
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
          onUpdate={onUpdate}
          {...account}
        />
      )}
      <main
        {...(small ? { "data-surface": "shell" } : {})}
        className={
          small
            ? "relative mx-auto flex max-inline-180 enter-rise flex-col gap-3.5 px-4 pbs-3.5 pbe-[calc(7.5rem+env(safe-area-inset-bottom))]"
            : "relative flex min-inline-0 flex-1 enter-rise flex-col gap-4 rounded-3xl bg-card px-6 pbs-5 pbe-6 inset-shadow-rim"
        }
        style={enterStyle(small ? 0 : 1)}
      >
        <PageFrame />
      </main>
      {small ? (
        <BottomBar
          navigation={props.navigation}
          role={props.role}
          items={props.items}
          unreadCount={unreadCount}
          onUpdate={onUpdate}
          {...account}
        />
      ) : (
        <ReportDialog kind={report} onClose={() => setReport(null)} />
      )}
      {/* Said once when the button appears, wherever the focus is. */}
      <p role="status" className="sr-only">
        {onUpdate ? t("app.update.description") : null}
      </p>
    </Entrance>
  );
}
