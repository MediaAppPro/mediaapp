import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";

const item =
  "inline-flex min-block-11 items-center rounded-full px-4 text-sm font-medium text-muted-foreground transition-colors duration-base ease-out hover:text-foreground aria-[current=page]:bg-block aria-[current=page]:text-foreground";

/** The way between the pages of an organization's settings. */
export function SettingsNav() {
  const { t } = useTranslation();
  return (
    <nav aria-label={t("app.nav.settings")} className="flex flex-wrap gap-1">
      <Link to="/settings/members" className={item}>
        {t("app.members.title")}
      </Link>
      <Link to="/settings/modules" className={item}>
        {t("app.modules.title")}
      </Link>
    </nav>
  );
}
