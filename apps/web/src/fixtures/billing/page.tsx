import { useTranslation } from "react-i18next";

export function Page() {
  const { t } = useTranslation("billing");
  return <h1>{t("billing.page.title")}</h1>;
}
