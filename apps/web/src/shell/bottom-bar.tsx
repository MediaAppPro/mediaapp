// The shell below 1024px (ui-direction-f-small-screens.md, section 2): a
// floating bottom bar with Home, Items, Inbox and "More", which opens a
// sheet with everything else the rail and the account menu hold, the
// modules' entries included (#92, decision 6).
import {
  LOCALES,
  type Locale,
  type Role,
  type SessionUser,
} from "@mediaapp/shared";
import {
  Button,
  SegmentedControl,
  SegmentedControlItem,
  Sheet,
  SheetClose,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
  SlidingIndicator,
  useLocale,
} from "@mediaapp/ui";
import { Link, useLocation } from "@tanstack/react-router";
import type { TFunction } from "i18next";
import {
  BugIcon,
  CheckIcon,
  ChevronRightIcon,
  CircleUserIcon,
  EllipsisIcon,
  HouseIcon,
  InboxIcon,
  LayersIcon,
  LayoutGridIcon,
  LanguagesIcon,
  LogOutIcon,
  MessageSquareIcon,
  PaletteIcon,
  RefreshCwIcon,
  SettingsIcon,
  UsersIcon,
} from "lucide-react";
import { type ReactNode, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { errorMessage } from "../explain.ts";
import { useChooseLocale } from "../language.ts";
import type { NavigationItem } from "../navigation.ts";
import { CountBadge } from "../notifications/parts.tsx";
import type { Theme } from "../preferences.ts";
import { Failure } from "../pages/entry.tsx";
import {
  type SettingsTab,
  settingsHome,
  useSettingsTabs,
} from "../settings-tabs.ts";
import {
  APPEARANCES,
  languagesFit,
  personInitials,
} from "./account-choices.ts";
import type { ReportKind } from "./feedback.tsx";
import { useThemeChoice } from "./theme-choice.ts";
import {
  ManageMembersLabel,
  useWorkspaceManagement,
  useWorkspaceSwitch,
} from "./workspace-switcher.tsx";
import { workspaceName } from "../workspace-admin.ts";

/** A destination of the bar or the sheet: where it leads and its icon. */
export interface Destination {
  key: string;
  to: string;
  label: string;
  icon: ReactNode;
  exact?: boolean;
  /** The part of the app it opens, when that is more than its page. */
  section?: string;
  /** Its name for screen readers, when that says more than the label. */
  name?: string;
}

/** Whether the page at `pathname` is `path` or under it. */
function within(pathname: string, path: string): boolean {
  return pathname === path || pathname.startsWith(`${path}/`);
}

const barItem =
  "relative flex min-block-13 min-inline-0 flex-col items-center justify-center gap-0.5 rounded-full px-1 type-label text-muted-foreground transition-[color,scale] duration-fast ease-out select-none active:scale-92 data-current:text-primary-foreground [&_svg]:block-5.5 [&_svg]:inline-5.5 [&_svg]:shrink-0";

/** The icon of an entry, or its label's first letter when it has none. */
function entryIcon(item: NavigationItem, label: string): ReactNode {
  return item.icon ? (
    <item.icon aria-hidden="true" />
  ) : (
    <span aria-hidden="true" className="text-base font-semibold">
      {Array.from(label)[0]}
    </span>
  );
}

/** A row of a block in the sheet: a link or a button, 52px high. */
const sheetRow =
  "relative flex min-block-13 inline-full items-center gap-3 px-3.5 text-start text-sm transition-colors duration-fast ease-out select-none -outline-offset-2 before:absolute before:inset-x-3.5 before:inset-bs-0 before:block-px before:bg-border first:before:hidden active:bg-block aria-[current=page]:font-semibold [&_svg]:block-5 [&_svg]:inline-5 [&_svg]:shrink-0";

/** Rows on the well colour, in one block. */
function Block({ children }: { children: ReactNode }) {
  return (
    <div className="flex shrink-0 flex-col overflow-hidden rounded-group bg-well inset-shadow-rim">
      {children}
    </div>
  );
}

/** What a link row of the sheet shows: an icon, its label and a chevron. */
function RowContent(props: { icon: ReactNode; label: ReactNode }) {
  return (
    <>
      {props.icon}
      <span className="min-inline-0 flex-1 truncate">{props.label}</span>
      <ChevronRightIcon
        aria-hidden="true"
        className="text-muted-foreground rtl:rotate-180"
      />
    </>
  );
}

/**
 * The top of the sheet (#105, section 7): the workspaces to switch to, the
 * current one checked, with names in full, and the pages that manage them.
 * Nothing while the person can open one workspace only: Settings then has
 * the way to its members.
 */
function WorkspaceRows(props: { onDone: () => void }) {
  const { t } = useTranslation();
  const offer = useWorkspaceSwitch();
  const manage = useWorkspaceManagement();
  if (!offer) return null;
  const label = t("app.workspaces.title");
  const rows: ReactNode[] = [];
  for (const workspace of manage.members) {
    rows.push(
      <Link
        key={`members-${workspace.id}`}
        to="/settings/workspaces/$number"
        params={{ number: String(workspace.number) }}
        className={sheetRow}
        onClick={props.onDone}
      >
        <RowContent
          icon={<UsersIcon aria-hidden="true" />}
          label={<ManageMembersLabel workspace={workspace} />}
        />
      </Link>,
    );
  }
  if (manage.workspaces) {
    rows.push(
      <Link
        key="workspaces"
        to="/settings/workspaces"
        className={sheetRow}
        onClick={props.onDone}
      >
        <RowContent
          icon={<LayoutGridIcon aria-hidden="true" />}
          label={t("app.switcher.manage_workspaces")}
        />
      </Link>,
    );
  }
  return (
    <div className="flex flex-col gap-2">
      <span className="ps-1 type-secondary text-muted-foreground">{label}</span>
      <Block>
        {offer.workspaces.map((workspace) => {
          const current = workspace.id === offer.current.id;
          return (
            <button
              key={workspace.id}
              type="button"
              className={sheetRow}
              {...(current ? { "aria-current": "true" } : {})}
              onClick={() => {
                props.onDone();
                offer.choose(workspace);
              }}
            >
              <span className="min-inline-0 flex-1 py-3 break-words">
                <bdi dir="auto">{workspaceName(t, workspace)}</bdi>
              </span>
              {current ? (
                <CheckIcon aria-hidden="true" className="text-primary" />
              ) : null}
            </button>
          );
        })}
      </Block>
      {rows.length > 0 ? <Block>{rows}</Block> : null}
    </div>
  );
}

/** A choice in a row of the sheet: its icon, its name and the choice. */
function ChoiceRow<T extends string>(props: {
  icon: ReactNode;
  label: string;
  value: T;
  options: readonly {
    value: T;
    name: string;
    lang?: string;
    content: ReactNode;
  }[];
  onChange: (value: T) => void;
}) {
  const id = useId();
  return (
    <div className={sheetRow}>
      {props.icon}
      <span id={id} className="min-inline-0 flex-1">
        {props.label}
      </span>
      <SegmentedControl
        aria-labelledby={id}
        value={props.value}
        onValueChange={(value) => props.onChange(value as T)}
        className="-me-2 my-1 shrink-0 max-lg:inline-grid max-lg:inline-fit"
      >
        {props.options.map((option) => (
          <SegmentedControlItem
            key={option.value}
            value={option.value}
            aria-label={option.name}
            className="min-inline-12 px-0"
            {...(option.lang ? { lang: option.lang } : {})}
          >
            {option.content}
          </SegmentedControlItem>
        ))}
      </SegmentedControl>
    </div>
  );
}

/**
 * The "More" sheet: the account menu's content (who is signed in, the
 * profile, the colour scheme and the language, the bug report and feedback
 * entries, "Sign out") with the destinations the bar has no room for. The
 * two report entries are always there. The update row comes first while the
 * server runs another build (#49). A report replaces the sheet's
 * content; it does not open a second sheet.
 */
function MoreSheet(props: {
  rest: readonly Destination[];
  current: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  role: Role;
  user?: SessionUser;
  onSignOut?: () => Promise<void>;
  onUpdate: (() => void) | null;
}) {
  const { t } = useTranslation();
  const locale = useLocale();
  // A language or colour scheme the profile did not take: it is still
  // shown, until the app loads again.
  const [unsaved, setUnsaved] = useState<unknown>(null);
  const chooseLocale = useChooseLocale(setUnsaved);
  const [theme, chooseTheme] = useThemeChoice(setUnsaved);
  const { open, onOpenChange: setOpen } = props;
  const [report, setReport] = useState<ReportKind | null>(null);
  const [languageFailed, setLanguageFailed] = useState(false);
  const [signOutFailure, setSignOutFailure] = useState<unknown>(null);
  const { user, onSignOut } = props;
  const label = t("app.nav.more");

  return (
    <Sheet
      open={open}
      onOpenChange={setOpen}
      onOpenChangeComplete={(isOpen) => {
        if (isOpen) return;
        // It opens again on its first content, with nothing left over.
        setReport(null);
        setLanguageFailed(false);
        setUnsaved(null);
        setSignOutFailure(null);
      }}
    >
      <SheetTrigger
        className={barItem}
        data-more-trigger=""
        {...(props.onUpdate ? { "aria-label": t("app.nav.more.update") } : {})}
        {...(props.current || open ? { "data-current": "" } : {})}
      >
        <span className="relative flex">
          <EllipsisIcon aria-hidden="true" />
          {props.onUpdate ? (
            <span
              aria-hidden="true"
              className="absolute -inset-bs-0.5 -inset-e-1 block-2.5 inline-2.5 rounded-full bg-primary ring-2 ring-card in-data-current:bg-primary-foreground in-data-current:ring-primary"
            />
          ) : null}
        </span>
        <span className="max-inline-full truncate">{label}</span>
      </SheetTrigger>
      <SheetContent showCloseButton={false}>
        {report ? (
          <>
            <SheetHeader>
              <SheetTitle>{t(`app.report.${report}`)}</SheetTitle>
              <SheetDescription>
                {t(`app.report.${report}.soon`)}
              </SheetDescription>
            </SheetHeader>
            <SheetFooter>
              <SheetClose render={<Button variant="secondary" />}>
                {t("app.report.close")}
              </SheetClose>
            </SheetFooter>
          </>
        ) : (
          <>
            <SheetTitle className="sr-only">{label}</SheetTitle>
            {props.onUpdate ? (
              <Block>
                <button
                  type="button"
                  data-update=""
                  className={sheetRow}
                  onClick={props.onUpdate}
                >
                  <RefreshCwIcon aria-hidden="true" />
                  <span className="flex min-inline-0 flex-1 flex-col py-2.5">
                    <span className="font-semibold">{t("app.update")}</span>
                    <span className="type-secondary text-muted-foreground">
                      {t("app.update.description")}
                    </span>
                  </span>
                </button>
              </Block>
            ) : null}
            <WorkspaceRows onDone={() => setOpen(false)} />
            <div className="flex items-center gap-3">
              <span
                aria-hidden="true"
                className="flex block-11 inline-11 shrink-0 items-center justify-center rounded-full bg-accent text-base font-semibold text-accent-foreground inset-shadow-rim"
              >
                {user ? personInitials(user.name) : null}
              </span>
              <div className="flex min-inline-0 flex-1 flex-col">
                {user ? (
                  <>
                    <bdi className="max-inline-full self-start truncate font-semibold">
                      {user.name}
                    </bdi>
                    <bdi className="max-inline-full self-start truncate type-secondary text-muted-foreground">
                      {user.email}
                    </bdi>
                  </>
                ) : null}
                <span className="truncate type-secondary text-muted-foreground">
                  {t(`app.role.${props.role}`)}
                </span>
              </div>
            </div>
            {props.rest.length > 0 ? (
              <nav aria-label={label}>
                <Block>
                  {props.rest.map((destination) => (
                    <Link
                      key={destination.key}
                      // Module paths are not in the route types (see router.tsx).
                      to={destination.to as never}
                      activeOptions={{ exact: destination.exact ?? false }}
                      className={sheetRow}
                      onClick={() => setOpen(false)}
                    >
                      {destination.icon}
                      <span className="min-inline-0 flex-1 truncate">
                        {destination.label}
                      </span>
                      <ChevronRightIcon
                        aria-hidden="true"
                        className="text-muted-foreground rtl:rotate-180"
                      />
                    </Link>
                  ))}
                </Block>
              </nav>
            ) : null}
            <Block>
              <ChoiceRow
                icon={<PaletteIcon aria-hidden="true" />}
                label={t("app.theme.label")}
                value={theme}
                options={APPEARANCES.map(({ theme: value, Icon }) => ({
                  value: value as Theme,
                  name: t(`app.theme.${value}`),
                  content: <Icon aria-hidden="true" />,
                }))}
                onChange={(next) => {
                  setUnsaved(null);
                  chooseTheme(next);
                }}
              />
              {languagesFit() ? (
                <ChoiceRow
                  icon={<LanguagesIcon aria-hidden="true" />}
                  label={t("app.language.label")}
                  value={locale}
                  options={LOCALES.map((value) => ({
                    value,
                    name: t(`app.language.${value}`),
                    lang: value,
                    content: t(`app.language.${value}.short`),
                  }))}
                  onChange={(next: Locale) => {
                    setUnsaved(null);
                    setLanguageFailed(false);
                    void chooseLocale(next).then((changed) =>
                      setLanguageFailed(!changed),
                    );
                  }}
                />
              ) : (
                <Link
                  to="/account/profile"
                  className={sheetRow}
                  onClick={() => setOpen(false)}
                >
                  <RowContent
                    icon={<LanguagesIcon aria-hidden="true" />}
                    label={t("app.language.label")}
                  />
                </Link>
              )}
            </Block>
            {languageFailed ? (
              <Failure>{t("app.language.failed")}</Failure>
            ) : null}
            {unsaved === null ? null : (
              <Failure>
                <span className="block font-medium">
                  {t("app.profile.unsaved")}
                </span>
                {errorMessage(t, unsaved)}
              </Failure>
            )}
            <Block>
              <button
                type="button"
                className={sheetRow}
                onClick={() => setReport("bug")}
              >
                <BugIcon aria-hidden="true" />
                {t("app.report.bug")}
              </button>
              <button
                type="button"
                className={sheetRow}
                onClick={() => setReport("feedback")}
              >
                <MessageSquareIcon aria-hidden="true" />
                {t("app.report.feedback")}
              </button>
            </Block>
            {signOutFailure === null ? null : (
              <Failure>
                <span className="block font-medium">
                  {t("app.sign_out.failed")}
                </span>
                {errorMessage(t, signOutFailure)}
              </Failure>
            )}
            {onSignOut ? (
              <Block>
                <button
                  type="button"
                  className={sheetRow}
                  onClick={() => {
                    setSignOutFailure(null);
                    onSignOut().catch((error: unknown) =>
                      setSignOutFailure(error),
                    );
                  }}
                >
                  <LogOutIcon aria-hidden="true" className="rtl:-scale-x-100" />
                  {t("app.sign_out")}
                </button>
              </Block>
            ) : null}
            {/* For keyboards and screen readers; a finger drags or taps
                outside. Seen only while it has the focus. */}
            <SheetClose
              render={
                <Button
                  variant="secondary"
                  className="sr-only focus-visible:not-sr-only"
                />
              }
            >
              {t("app.report.close")}
            </SheetClose>
          </>
        )}
      </SheetContent>
    </Sheet>
  );
}

/**
 * What the bar and the "More" sheet lead to. The bar is always Home, Items
 * (for those who read items) and Inbox, whatever modules are on; the
 * modules' entries, the profile and, for whoever is shown them, the settings
 * are in "More". Home lists the modules' entries too.
 */
export function shellDestinations(input: {
  t: TFunction;
  items: boolean;
  navigation: readonly NavigationItem[];
  role: Role;
  /** The person's settings (see settings-tabs.ts). */
  settings: readonly SettingsTab[];
  unreadCount: number | null;
}): { bar: Destination[]; rest: Destination[] } {
  const { t } = input;
  const count = input.unreadCount ?? 0;
  const bar: Destination[] = [
    {
      key: "home",
      to: "/",
      exact: true,
      label: t("app.nav.home"),
      icon: <HouseIcon aria-hidden="true" />,
    },
    ...(input.items
      ? [
          {
            key: "items",
            to: "/items",
            label: t("app.nav.items"),
            icon: <LayersIcon aria-hidden="true" />,
          },
        ]
      : []),
    {
      key: "inbox",
      to: "/inbox",
      label: t("app.inbox.title"),
      ...(count > 0 ? { name: t("app.inbox.name.unread", { count }) } : {}),
      icon: (
        <span className="relative flex">
          <InboxIcon aria-hidden="true" />
          <span className="absolute -inset-bs-1.5 -inset-e-2.5">
            <CountBadge count={input.unreadCount} />
          </span>
        </span>
      ),
    },
  ];
  const modules = input.navigation.map((item): Destination => {
    const label = t(item.key, { ns: item.moduleId });
    return {
      key: item.key,
      to: item.path,
      label,
      icon: entryIcon(item, label),
    };
  });
  const settings = settingsHome(input.role, input.settings);
  const own: Destination[] = [
    {
      key: "profile",
      to: "/account/profile",
      label: t("app.profile.title"),
      icon: <CircleUserIcon aria-hidden="true" />,
    },
    ...(settings
      ? [
          {
            key: "settings",
            to: settings,
            section: "/settings",
            label: t("app.nav.settings"),
            icon: <SettingsIcon aria-hidden="true" />,
          },
        ]
      : []),
  ];
  return { bar, rest: [...modules, ...own] };
}

/**
 * The bottom bar: a floating pill with Home, Items, Inbox and "More". The
 * current one has the sliding indicator; "More" has it for the pages inside
 * it and while its sheet is open.
 */
export function BottomBar(props: {
  navigation: readonly NavigationItem[];
  role: Role;
  /** Whether the user reads items: the "Items" entry, after Home. */
  items: boolean;
  /** The unread count on the Inbox entry; null before it is known. */
  unreadCount: number | null;
  /** Loads the newer app; null while there is none. */
  onUpdate: (() => void) | null;
  user?: SessionUser;
  onSignOut?: () => Promise<void>;
}) {
  const { t } = useTranslation();
  const pathname = useLocation({ select: (location) => location.pathname });
  // While the sheet is open the indicator is on "More", and the current
  // page's entry looks like the others.
  const [open, setOpen] = useState(false);
  const { bar, rest } = shellDestinations({
    t,
    items: props.items,
    navigation: props.navigation,
    role: props.role,
    settings: useSettingsTabs(),
    unreadCount: props.unreadCount,
  });
  // One destination is current: the longest path the page is within, so a
  // page under another destination's path marks only its own.
  const current = [...bar, ...rest]
    .filter((destination) =>
      destination.exact
        ? pathname === destination.to
        : within(pathname, destination.section ?? destination.to),
    )
    .sort((a, b) => b.to.length - a.to.length)[0];
  const inMore = current !== undefined && rest.includes(current);
  return (
    <>
      {/* The page fades out behind the bar. */}
      <div
        aria-hidden="true"
        className="pointer-events-none fixed inset-x-0 inset-be-0 z-30 block-37.5 bg-linear-to-b from-transparent to-background to-62%"
      />
      <div className="fixed inset-x-4 inset-be-[calc(1.125rem+env(safe-area-inset-bottom))] z-40">
        <nav aria-label={t("app.nav.label")} className="mx-auto max-inline-180">
          <div className="relative isolate grid auto-cols-fr grid-flow-col rounded-full bg-card p-1.5 shadow-lift inset-shadow-rim">
            {bar.map((destination) => (
              <Link
                key={destination.key}
                // Module paths are not in the route types (see router.tsx).
                to={destination.to as never}
                activeOptions={{ exact: destination.exact ?? false }}
                className={barItem}
                {...(destination.name
                  ? { "aria-label": destination.name }
                  : {})}
                {...(!open && destination === current
                  ? { "data-current": "" }
                  : {})}
              >
                {destination.icon}
                <span className="max-inline-full truncate">
                  {destination.label}
                </span>
              </Link>
            ))}
            <MoreSheet
              rest={rest}
              current={inMore}
              open={open}
              onOpenChange={setOpen}
              role={props.role}
              onUpdate={props.onUpdate}
              {...(props.user ? { user: props.user } : {})}
              {...(props.onSignOut ? { onSignOut: props.onSignOut } : {})}
            />
            <SlidingIndicator
              selector="[data-current]"
              className="rounded-full bg-primary"
            />
          </div>
        </nav>
      </div>
    </>
  );
}
