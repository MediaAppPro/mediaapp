// What stays while the pages of one part of the app change (#151): the way
// between them. It is outside the pages, so that its mark can slide from the
// page someone leaves to the one they open, and the keyboard's place in it
// is kept. The pages themselves cross-fade.
import { CrossFade, PageHeaderPlace, PageTabs, pageTab } from "@mediaapp/ui";
import { Link, Outlet, isNotFound, useMatches } from "@tanstack/react-router";
import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import { useSettingsTabs } from "../settings-tabs.ts";

/** The way between the settings pages the person is shown. */
function SettingsNav() {
  const { t } = useTranslation();
  return (
    <PageTabs aria-label={t("app.nav.settings")}>
      {useSettingsTabs().map((tab) => (
        // A workspace's page has its number in the address.
        <Link key={tab.to} to={tab.to as never} className={pageTab}>
          <bdi className="truncate">{tab.label}</bdi>
        </Link>
      ))}
    </PageTabs>
  );
}

/** The views beside the list of all items: Programmes and Trash. */
function ItemsNav() {
  const { t } = useTranslation();
  return (
    <PageTabs aria-label={t("app.nav.items")}>
      <Link to="/items" activeOptions={{ exact: true }} className={pageTab}>
        <span className="truncate">{t("app.items.all")}</span>
      </Link>
      <Link to="/items/programmes" className={pageTab}>
        <span className="truncate">{t("app.items.programmes")}</span>
      </Link>
      <Link to="/items/trash" className={pageTab}>
        <span className="truncate">{t("app.items.trash")}</span>
      </Link>
    </PageTabs>
  );
}

const ITEM_VIEWS: readonly string[] = [
  "/items",
  "/items/programmes",
  "/items/trash",
];

/**
 * The page, with the way between its neighbours above it. Below 1024px the
 * page's header comes first and the tabs under it
 * (ui-direction-f-small-screens.md, section 2): the header is drawn in a
 * place of its own before them, so it is also read first (#151).
 */
export function PageFrame() {
  const settings = useSettingsTabs().length > 0;
  const [place, setPlace] = useState<HTMLElement | null>(null);
  const page = useMatches({
    select: (matches) => {
      // The page is the first route under the root, or under the workspace
      // for a module's. What changes further down is that page's own: tabs
      // it keeps in place must not fade with it.
      const [, first, second] = matches;
      const page = first?.fullPath === "/w/$workspace" ? second : first;
      const missing = matches.some(
        ({ status, error }) => status === "notFound" || isNotFound(error),
      );
      return {
        route: missing || !page ? "" : page.fullPath,
        // Not the search: a filter changes a part of its page, not the page.
        key: `${page?.pathname}:${page?.status}`,
      };
    },
    structuralSharing: true,
  });
  let nav: ReactNode = null;
  if (settings && page.route.startsWith("/settings/")) nav = <SettingsNav />;
  else if (ITEM_VIEWS.includes(page.route)) nav = <ItemsNav />;
  return (
    <>
      {/* Empty from 1024px. It fades with the page its header is of. */}
      <CrossFade on={page.key}>
        <div ref={setPlace} className="contents" />
      </CrossFade>
      {nav}
      <CrossFade on={page.key}>
        <PageHeaderPlace value={place}>
          <Outlet />
        </PageHeaderPlace>
      </CrossFade>
    </>
  );
}
