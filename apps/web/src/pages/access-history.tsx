// Settings → Access history (#105, decision 15), for owners and admins:
// every access change, newest first, narrowed to one workspace or one role.
// A workspace's page shows its own part of it with the same list.
import type { AccessHistoryEntry, AccessHistoryPage } from "@mediaapp/shared";
import { Button, PageHeader, useLocale } from "@mediaapp/ui";
import {
  type ErrorComponentProps,
  getRouteApi,
  useNavigate,
} from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { errorMessage } from "../explain.ts";
import { NONE, Choice } from "../items/choice.tsx";
import { formatMoment } from "../items/labels.ts";
import { useMorePages } from "../items/more.ts";
import {
  type AccessFilter,
  accessHistory,
  type HistoryNames,
  actorName,
  describeChange,
  personName,
  roleName,
  workspaceName,
} from "../workspace-admin.ts";
import { Failure } from "./entry.tsx";
import { SettingsHeader } from "./settings-nav.tsx";
import { Failed, Loading } from "./states.tsx";

const route = getRouteApi("/settings/access-history");

/**
 * Who changed what, and when, newest first, with older changes a page at a
 * time. `withSubject` names the workspace or role each change was made to.
 */
export function HistoryList(props: {
  page: AccessHistoryPage;
  names: HistoryNames;
  withSubject: boolean;
  onMore: (cursor: string) => Promise<AccessHistoryPage>;
}) {
  const { t } = useTranslation();
  const locale = useLocale();
  const [failure, setFailure] = useState<unknown>(null);
  const older = useMorePages(
    props.page,
    props.page.nextCursor,
    props.onMore,
    (error) => setFailure(error),
  );
  const entries: AccessHistoryEntry[] = [
    ...props.page.entries,
    ...older.pages.flatMap((page) => page.entries),
  ];
  if (entries.length === 0) {
    return (
      <p className="text-sm text-muted-foreground">{t("app.access.none")}</p>
    );
  }
  return (
    <div className="flex flex-col gap-3">
      <ol className="flex flex-col">
        {entries.map((entry) => (
          <li
            key={entry.id}
            className="flex flex-col gap-0.5 border-be py-3 last:border-be-0"
          >
            <span className="text-sm">
              {/* A person's name is kept apart; the app's own words are not. */}
              {entry.actorId !== null &&
              personName(props.names, entry.actorId) !== undefined &&
              entry.actorId !== props.names.viewerId ? (
                <bdi className="font-medium">
                  {actorName(t, entry.actorId, props.names)}
                </bdi>
              ) : (
                <span className="font-medium">
                  {actorName(t, entry.actorId, props.names)}
                </span>
              )}
              <span className="text-muted-foreground">
                {t("app.items.list.separator")}
                {formatMoment(locale, entry.at)}
              </span>
            </span>
            {/* In the page's language, its names kept apart inside it. */}
            <span className="block text-sm text-muted-foreground">
              {describeChange(t, entry, props.names, props.withSubject)}
            </span>
          </li>
        ))}
      </ol>
      {failure ? <Failure>{errorMessage(t, failure)}</Failure> : null}
      {older.cursor ? (
        <div>
          <Button
            variant="secondary"
            disabled={older.loading}
            aria-busy={older.loading}
            onClick={() => {
              setFailure(null);
              older.more();
            }}
          >
            {t(older.loading ? "app.loading" : "app.access.more")}
          </Button>
        </div>
      ) : null}
    </div>
  );
}

function Header() {
  const { t } = useTranslation();
  return (
    <SettingsHeader
      header={() => (
        <PageHeader
          title={t("app.access.title")}
          description={t("app.access.description")}
        />
      )}
    />
  );
}

/** What the page loads: the first page, and the names it shows. */
export interface AccessHistoryData {
  page: AccessHistoryPage;
  names: HistoryNames;
  filter: AccessFilter;
}

/** The full access history with its two filters. */
export function AccessHistoryView(props: {
  data: AccessHistoryData;
  onFilter: (filter: AccessFilter) => void;
  onMore: (cursor: string) => Promise<AccessHistoryPage>;
}) {
  const { t } = useTranslation();
  const { names, filter } = props.data;
  return (
    <>
      <Header />
      <div
        className="flex flex-wrap gap-2"
        role="group"
        aria-label={t("app.access.filter")}
      >
        <Choice
          label={t("app.access.filter.workspace")}
          none={t("app.access.filter.any_workspace")}
          value={
            filter.workspace === undefined ? NONE : String(filter.workspace)
          }
          options={names.workspaces.map((workspace) => ({
            value: String(workspace.number),
            label: `${workspace.number} · ${workspaceName(t, workspace)}`,
          }))}
          onChange={(value) =>
            props.onFilter({
              ...(value === NONE ? {} : { workspace: Number(value) }),
            })
          }
        />
        <Choice
          label={t("app.access.filter.role")}
          none={t("app.access.filter.any_role")}
          value={filter.role ?? NONE}
          options={names.roles.map((role) => ({
            value: role.id,
            label: roleName(t, role),
          }))}
          onChange={(value) =>
            props.onFilter({ ...(value === NONE ? {} : { role: value }) })
          }
        />
      </div>
      <HistoryList
        page={props.data.page}
        names={names}
        withSubject
        onMore={props.onMore}
      />
    </>
  );
}

export function AccessHistorySettings() {
  const data = route.useLoaderData();
  const { api } = route.useRouteContext();
  const navigate = useNavigate();
  if (!api) return null;
  return (
    <AccessHistoryView
      data={data}
      onFilter={(filter) => {
        void navigate({
          to: "/settings/access-history",
          search: {
            ...(filter.workspace === undefined
              ? {}
              : { workspace: filter.workspace }),
            ...(filter.role === undefined ? {} : { role: filter.role }),
          },
        });
      }}
      onMore={(cursor) => accessHistory(api, data.filter, cursor)}
    />
  );
}

export function AccessHistoryLoading() {
  return (
    <>
      <Header />
      <Loading />
    </>
  );
}

export function AccessHistoryFailed({ error }: ErrorComponentProps) {
  return (
    <>
      <Header />
      <Failed error={error} />
    </>
  );
}
