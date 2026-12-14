import { SlidingIndicator, useSmallScreen } from "@mediaapp/ui";
import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";

const item =
  "inline-flex min-block-11 items-center rounded-full px-4 text-sm font-medium text-muted-foreground transition-colors duration-base ease-out hover:text-foreground aria-[current=page]:bg-block aria-[current=page]:text-foreground";

/** Below 1024px: equal segments on a full-width track, as tabs are. */
const segment =
  "flex min-block-11 min-inline-0 items-center justify-center rounded-full px-3 text-sm font-medium text-muted-foreground transition-colors duration-base ease-out aria-[current=page]:text-foreground";

/** The views beside the list of all items: Programmes and Trash. */
export function ItemsNav() {
  const { t } = useTranslation();
  const small = useSmallScreen();
  const links = (className: string) => (
    <>
      <Link to="/items" activeOptions={{ exact: true }} className={className}>
        <span className="truncate">{t("app.items.all")}</span>
      </Link>
      <Link to="/items/programmes" className={className}>
        <span className="truncate">{t("app.items.programmes")}</span>
      </Link>
      <Link to="/items/trash" className={className}>
        <span className="truncate">{t("app.items.trash")}</span>
      </Link>
    </>
  );
  if (small) {
    return (
      <nav
        aria-label={t("app.nav.items")}
        className="relative isolate grid auto-cols-fr grid-flow-col rounded-full bg-muted p-1"
      >
        {links(segment)}
        <SlidingIndicator className="rounded-full bg-card shadow-thumb inset-shadow-rim" />
      </nav>
    );
  }
  return (
    <nav aria-label={t("app.nav.items")} className="flex flex-wrap gap-1">
      {links(item)}
    </nav>
  );
}

/**
 * The top of the list, the Programmes view and the Trash: the views above
 * the title, or, below 1024px, as tabs under it, with the actions after.
 */
export function ItemsHeader(props: {
  header: (actions: ReactNode) => ReactNode;
  actions?: ReactNode;
}) {
  const small = useSmallScreen();
  if (small) {
    return (
      <>
        {props.header(null)}
        <ItemsNav />
        {props.actions ? (
          <div className="flex flex-col gap-2">{props.actions}</div>
        ) : null}
      </>
    );
  }
  return (
    <>
      <ItemsNav />
      {props.header(props.actions)}
    </>
  );
}

/**
 * A title someone wrote, as a page's title: in its own direction, starting
 * where the page's lines start. Below 1024px the header keeps it to one
 * line, cut at its own end.
 */
export function WrittenTitle({ text }: { text: string }) {
  const small = useSmallScreen();
  if (!small) return <bdi>{text}</bdi>;
  return (
    <span className="flex">
      <bdi className="min-inline-0 truncate">{text}</bdi>
    </span>
  );
}
