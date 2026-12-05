import { useTranslation } from "react-i18next";

export function Page() {
  const { t } = useTranslation("notes");
  return <h1>{t("notes.page.title")}</h1>;
}
