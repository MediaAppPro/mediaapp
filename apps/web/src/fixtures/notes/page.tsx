import { PageHeader } from "@mediaapp/ui";
import { useTranslation } from "react-i18next";

export function Page() {
  const { t } = useTranslation("notes");
  return <PageHeader title={t("notes.page.title")} />;
}
