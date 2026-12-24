import { Button, HoverCard, HoverCardTrigger } from "@mediaapp/ui";
import { RefreshCwIcon } from "lucide-react";
import { useTranslation } from "react-i18next";
import { RailCard } from "./rail-card.tsx";

/**
 * The rail's update button (#49), there only while the server runs another
 * build than this page. It never presses itself: the page may hold
 * something half written.
 */
export function UpdateButton(props: { onUpdate: () => void }) {
  const { t } = useTranslation();
  return (
    <HoverCard>
      <HoverCardTrigger
        render={
          <Button
            size="icon"
            data-update=""
            aria-label={t("app.update")}
            aria-description={t("app.update.description")}
            onClick={props.onUpdate}
          />
        }
      >
        <RefreshCwIcon aria-hidden="true" />
      </HoverCardTrigger>
      <RailCard
        icon={<RefreshCwIcon />}
        title={t("app.update")}
        description={t("app.update.description")}
      />
    </HoverCard>
  );
}
