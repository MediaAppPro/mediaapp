import {
  Button,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  dateTimeFormat,
  enterStyle,
  useLocale,
} from "@mediaapp/ui";
import { BellIcon, DownloadIcon, PlusIcon } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Board } from "./board.tsx";
import { Components } from "./components.tsx";

/**
 * The preview page, on the shell's sheet: the approved board under
 * "Overview", every shared component under "Components".
 */
export function Preview() {
  const { t } = useTranslation();
  const locale = useLocale();
  const asked = new URLSearchParams(location.search).get("view");
  const [view, setView] = useState(
    asked === "components" ? "components" : "overview",
  );
  const day = dateTimeFormat(locale, {
    weekday: "short",
    month: "short",
    day: "numeric",
  }).format(new Date(2026, 11, 5));
  return (
    <Tabs
      value={view}
      onValueChange={(value) => setView(value as string)}
      className="gap-4"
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
    </Tabs>
  );
}
