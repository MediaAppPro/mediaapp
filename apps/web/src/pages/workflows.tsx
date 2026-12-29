// Settings → Workflows (#173), for those who hold `workflows.manage`: the
// definitions, one for an item type and one for each programme that needs
// its own, each with its version and whether it is on. A row opens its page.
import type { WorkflowSummary } from "@mediaapp/shared";
import {
  Badge,
  EmptyState,
  Item,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemTitle,
  PageHeader,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  buttonVariants,
  useSmallScreen,
} from "@mediaapp/ui";
import {
  type ErrorComponentProps,
  Link,
  getRouteApi,
} from "@tanstack/react-router";
import { PlusIcon } from "lucide-react";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { type WorkflowListData, workflowName } from "../workflow-admin.ts";
import { SettingsHeader } from "./settings-nav.tsx";
import { Failed, Loading } from "./states.tsx";

const route = getRouteApi("/settings/workflows");

function Header(props: { children?: ReactNode }) {
  const { t } = useTranslation();
  return (
    <SettingsHeader
      actions={props.children}
      header={(actions) => (
        <PageHeader
          title={t("app.workflows.title")}
          description={t("app.workflows.description")}
        >
          {actions}
        </PageHeader>
      )}
    />
  );
}

function Status({ active }: { active: boolean }) {
  const { t } = useTranslation();
  return <Badge>{t(active ? "app.workflows.on" : "app.workflows.off")}</Badge>;
}

export function WorkflowList({ data }: { data: WorkflowListData }) {
  const { t } = useTranslation();
  const small = useSmallScreen();
  const { workflows } = data;
  const name = (workflow: WorkflowSummary) => workflowName(t, data, workflow);
  const programme = (workflow: WorkflowSummary) =>
    name(workflow).programme ?? t("app.workflows.programme.any");
  return (
    <>
      <Header>
        <Link to="/settings/workflows/new" className={buttonVariants()}>
          <PlusIcon aria-hidden="true" />
          {t("app.workflows.create")}
        </Link>
      </Header>
      {workflows.length === 0 ? (
        <EmptyState
          title={t("app.workflows.none")}
          description={t("app.workflows.none.description")}
        />
      ) : small ? (
        <ItemGroup role="list" aria-label={t("app.workflows.title")}>
          {workflows.map((workflow) => (
            <Item key={workflow.id} role="listitem">
              <ItemContent>
                <ItemTitle className="flex">
                  <Link
                    to="/settings/workflows/$workflowId"
                    params={{ workflowId: workflow.id }}
                    className="flex min-inline-0 after:absolute after:inset-0"
                  >
                    <bdi className="min-inline-0 truncate">
                      {name(workflow).type}
                    </bdi>
                  </Link>
                </ItemTitle>
                <ItemDescription className="flex">
                  <bdi className="min-inline-0 truncate">
                    {programme(workflow)}
                  </bdi>
                </ItemDescription>
                <ItemDescription>
                  {t("app.workflow.version", { version: workflow.version })}
                </ItemDescription>
              </ItemContent>
              <Status active={workflow.active} />
            </Item>
          ))}
        </ItemGroup>
      ) : (
        <Table aria-label={t("app.workflows.title")}>
          <TableHeader>
            <TableRow>
              <TableHead scope="col">{t("app.workflows.type")}</TableHead>
              <TableHead scope="col">{t("app.workflows.programme")}</TableHead>
              <TableHead scope="col">{t("app.workflows.version")}</TableHead>
              <TableHead scope="col">{t("app.workflows.status")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {workflows.map((workflow) => (
              <TableRow key={workflow.id}>
                <TableCell>
                  <Link
                    to="/settings/workflows/$workflowId"
                    params={{ workflowId: workflow.id }}
                    className="font-medium underline-offset-4 hover:underline"
                  >
                    <bdi>{name(workflow).type}</bdi>
                  </Link>
                </TableCell>
                <TableCell
                  className={
                    workflow.programmeId === null ? "text-muted-foreground" : ""
                  }
                >
                  <bdi>{programme(workflow)}</bdi>
                </TableCell>
                <TableCell>{workflow.version}</TableCell>
                <TableCell>
                  <Status active={workflow.active} />
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </>
  );
}

export function WorkflowsPage() {
  return <WorkflowList data={route.useLoaderData()} />;
}

export function WorkflowsLoading() {
  return (
    <>
      <Header />
      <Loading />
    </>
  );
}

export function WorkflowsFailed({ error }: ErrorComponentProps) {
  return (
    <>
      <Header />
      <Failed error={error} />
    </>
  );
}
