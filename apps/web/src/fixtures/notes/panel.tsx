import type { ItemPanelProps } from "@mediaapp/ui";
import { useTranslation } from "react-i18next";

export default function Panel({ itemId }: ItemPanelProps) {
  const { t } = useTranslation("notes");
  return <p data-item={itemId}>{t("notes.panel.body")}</p>;
}
