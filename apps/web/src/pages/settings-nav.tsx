import { SlidingIndicator, useSmallScreen } from "@mediaapp/ui";
import { Link, useRouteContext } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { isOwner } from "../email-admin.ts";

const item =
  "inline-flex min-block-11 items-center rounded-full px-4 text-sm font-medium text-muted-foreground transition-colors duration-base ease-out hover:text-foreground aria-[current=page]:bg-block aria-[current=page]:text-foreground";

/** Below 1024px: equal segments on a full-width track, as tabs are. */
const segment =
  "flex min-block-11 min-inline-0 items-center justify-center rounded-full px-3 text-sm font-medium text-muted-foreground transition-colors duration-base ease-out aria-[current=page]:text-foreground";

/** The way between the pages of an organization's settings. */
export function SettingsNav() {
  const { t } = useTranslation();
  const small = useSmallScreen();
  const { role } = useRouteContext({ from: "__root__" });
  const links = (className: string) => (
    <>
      <Link to="/settings/members" className={className}>
        <span className="truncate">{t("app.members.title")}</span>
      </Link>
      <Link to="/settings/modules" className={className}>
        <span className="truncate">{t("app.modules.title")}</span>
      </Link>
      {isOwner(role) ? (
        <Link to="/settings/email" className={className}>
          <span className="truncate">{t("app.email.title")}</span>
        </Link>
      ) : null}
    </>
  );
  if (small) {
    return (
      <nav
        aria-label={t("app.nav.settings")}
        className="relative isolate grid auto-cols-fr grid-flow-col rounded-full bg-muted p-1"
      >
        {links(segment)}
        <SlidingIndicator className="rounded-full bg-card shadow-thumb inset-shadow-rim" />
      </nav>
    );
  }
  return (
    <nav aria-label={t("app.nav.settings")} className="flex flex-wrap gap-1">
      {links(item)}
    </nav>
  );
}

/**
 * The top of a settings page: the way between the pages above the title,
 * or, below 1024px, as tabs under it, with the page's actions after both.
 */
export function SettingsHeader(props: {
  header: (actions: ReactNode) => ReactNode;
  actions?: ReactNode;
}) {
  const small = useSmallScreen();
  if (small) {
    return (
      <>
        {props.header(null)}
        <SettingsNav />
        {props.actions ? (
          <div className="flex flex-col gap-2">{props.actions}</div>
        ) : null}
      </>
    );
  }
  return (
    <>
      <SettingsNav />
      {props.header(props.actions)}
    </>
  );
}
