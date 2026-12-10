import {
  Button,
  Entrance,
  SlidingIndicator,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  enterStyle,
  useLocale,
} from "@mediaapp/ui";
import {
  ActivityIcon,
  ArchiveIcon,
  BellIcon,
  BugIcon,
  CircleCheckIcon,
  DownloadIcon,
  LayoutGridIcon,
  MessageSquareIcon,
  PlusIcon,
  SearchIcon,
  SettingsIcon,
  WorkflowIcon,
} from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Board } from "./board.tsx";
import { Components } from "./components.tsx";

const destinations = [
  { key: "monitoring", icon: ActivityIcon },
  { key: "projects", icon: LayoutGridIcon },
  { key: "review", icon: CircleCheckIcon },
  { key: "archive", icon: ArchiveIcon },
  { key: "workflows", icon: WorkflowIcon },
  { key: "settings", icon: SettingsIcon },
] as const;

/** The same page with one search parameter changed. */
function hrefWith(name: string, value: string | null): string {
  const search = new URLSearchParams(location.search);
  if (value === null) search.delete(name);
  else search.set(name, value);
  const query = search.toString();
  return query ? `?${query}` : location.pathname;
}

/**
 * The icon rail. The real one, with the app's navigation, comes with the app
 * shell; this one shows the shared sliding indicator running vertically.
 */
function Rail() {
  const { t } = useTranslation();
  const [current, setCurrent] = useState<string>("monitoring");
  return (
    <aside className="sticky inset-bs-3 flex block-[calc(100dvb-1.5rem)] inline-18 shrink-0 enter-rise flex-col items-center justify-between gap-4 self-start py-2">
      <div className="flex flex-col items-center gap-4">
        <span
          aria-hidden="true"
          className="flex block-12 inline-12 items-center justify-center rounded-xl bg-primary text-base font-semibold text-primary-foreground"
        >
          M
        </span>
        <Button
          variant="secondary"
          size="icon"
          aria-label={t("preview.shell.search")}
        >
          <SearchIcon />
        </Button>
      </div>
      <nav aria-label={t("preview.shell.organization")}>
        <ul className="relative isolate flex flex-col gap-1 rounded-full bg-card p-1.5 inset-shadow-rim">
          {destinations.map((destination) => (
            <li key={destination.key}>
              <a
                href={`#${destination.key}`}
                aria-current={current === destination.key ? "page" : undefined}
                aria-label={t(`preview.nav.${destination.key}`)}
                title={t(`preview.nav.${destination.key}`)}
                onClick={() => setCurrent(destination.key)}
                className="flex block-12 inline-12 items-center justify-center rounded-full text-muted-foreground transition-[color,scale] duration-base ease-out hover:text-foreground active:scale-92 aria-[current=page]:text-primary-foreground"
              >
                <destination.icon
                  aria-hidden="true"
                  className="block-5.5 inline-5.5"
                />
              </a>
            </li>
          ))}
          <SlidingIndicator className="rounded-full bg-primary" />
        </ul>
      </nav>
      <div className="flex flex-col items-center gap-2">
        <Button
          variant="secondary"
          size="icon"
          aria-label={t("preview.shell.bug")}
        >
          <BugIcon />
        </Button>
        <Button
          variant="secondary"
          size="icon"
          aria-label={t("preview.shell.feedback")}
        >
          <MessageSquareIcon />
        </Button>
        <Button
          size="icon"
          aria-label={t("preview.shell.account")}
          className="bg-accent text-accent-foreground"
        >
          {t("preview.shell.initial")}
        </Button>
      </div>
    </aside>
  );
}

/** Links that reload the page in another language or colour scheme. */
function Switches() {
  const { t } = useTranslation();
  const link = (name: string, value: string | null, label: string) => (
    <Button
      key={label}
      variant="ghost"
      nativeButton={false}
      render={<a href={hrefWith(name, value)} />}
    >
      {label}
    </Button>
  );
  return (
    <footer className="flex flex-wrap items-center gap-x-6 gap-y-2 text-sm text-muted-foreground">
      <nav
        aria-label={t("preview.shell.language")}
        className="flex flex-wrap items-center gap-1"
      >
        <span>{t("preview.shell.language")}</span>
        <span lang="en">{link("lng", "en", "English")}</span>
        <span lang="ar">{link("lng", "ar", "العربية")}</span>
      </nav>
      <nav
        aria-label={t("preview.shell.theme")}
        className="flex flex-wrap items-center gap-1"
      >
        <span>{t("preview.shell.theme")}</span>
        {link("theme", null, t("preview.shell.theme.system"))}
        {link("theme", "light", t("preview.shell.theme.light"))}
        {link("theme", "dark", t("preview.shell.theme.dark"))}
      </nav>
    </footer>
  );
}

/**
 * The preview: the approved board under "Overview", every shared component
 * under "Components".
 */
export function Preview() {
  const { t } = useTranslation();
  const locale = useLocale();
  const asked = new URLSearchParams(location.search).get("view");
  const [view, setView] = useState(
    asked === "components" ? "components" : "overview",
  );
  const day = new Intl.DateTimeFormat(locale, {
    weekday: "short",
    month: "short",
    day: "numeric",
  }).format(new Date(2026, 11, 5));
  return (
    <Entrance className="flex min-block-screen gap-3 p-3">
      <Rail />
      <Tabs
        value={view}
        onValueChange={(value) => setView(value as string)}
        render={<main />}
        className="min-inline-0 flex-1 gap-4 rounded-3xl bg-card px-6 pbs-5 pbe-6 inset-shadow-rim"
      >
        <header
          className="flex enter-rise flex-wrap items-center justify-between gap-3"
          style={enterStyle(0)}
        >
          <div className="flex flex-col gap-0.5">
            <h1 className="type-title">{t("preview.shell.title")}</h1>
            <span className="text-sm text-muted-foreground">
              {t("preview.shell.subtitle", {
                organization: t("preview.shell.organization"),
                day,
              })}
            </span>
          </div>
          <TabsList aria-label={t("preview.shell.views")}>
            <TabsTrigger value="overview">
              {t("preview.view.overview")}
            </TabsTrigger>
            <TabsTrigger value="components">
              {t("preview.view.components")}
            </TabsTrigger>
          </TabsList>
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="secondary" className="text-accent">
              <DownloadIcon />
              {t("preview.shell.update")}
            </Button>
            <Button>
              <PlusIcon />
              {t("preview.shell.assign")}
            </Button>
            <Button
              variant="secondary"
              size="icon"
              aria-label={t("preview.shell.notifications")}
            >
              <BellIcon />
            </Button>
          </div>
        </header>
        <TabsContent value="overview" className="flex flex-col gap-4">
          <Board />
        </TabsContent>
        <TabsContent value="components">
          <Components />
        </TabsContent>
        <Switches />
      </Tabs>
    </Entrance>
  );
}
