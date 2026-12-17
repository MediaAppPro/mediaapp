import { EmptyState, PageHeader } from "@mediaapp/ui";
import { useTranslation } from "react-i18next";

/**
 * A workspace-level page for a member in no workspace (#105, section 7):
 * invited without one into an organization with several. Items, the inbox
 * and the profile work as usual.
 */
export function NoWorkspace() {
  const { t } = useTranslation();
  return (
    <>
      <PageHeader title={t("app.no_workspace.title")} />
      <EmptyState
        title={t("app.no_workspace.heading")}
        description={t("app.no_workspace.description")}
      />
    </>
  );
}
