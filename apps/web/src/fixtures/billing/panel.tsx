import type { ItemPanelProps } from "@mediaapp/ui";
import { useTranslation } from "react-i18next";

export default function Panel({ itemId }: ItemPanelProps) {
  const { t } = useTranslation("billing");
  return <p data-item={itemId}>{t("billing.panel.body")}</p>;
}
