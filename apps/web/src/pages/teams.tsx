// Settings → Teams (#103), for every member: the teams by name, each with
// its leads and how many members it has, the active ones or the archived
// ones. Owners and admins create a team here; for anyone else "New team" is
// shown turned off, with the reason. A team's row opens its page.
import { teamRoutes } from "@mediaapp/shared";
import {
  Badge,
  Button,
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  EmptyState,
  FieldGroup,
  Item,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemTitle,
  PageHeader,
  SegmentedControl,
  SegmentedControlItem,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  useLocale,
  useSmallScreen,
} from "@mediaapp/ui";
import { useForm } from "@tanstack/react-form";
import {
  type ErrorComponentProps,
  Link,
  getRouteApi,
  useNavigate,
  useRouter,
} from "@tanstack/react-router";
import type { TFunction } from "i18next";
import { PlusIcon } from "lucide-react";
import { type ReactNode, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { checkForm, errorMessage } from "../explain.ts";
import { isAdmin } from "../module-admin.ts";
import { useSettingsTabs } from "../settings-tabs.ts";
import {
  type TeamDetail,
  type TeamFilter,
  type TeamSummary,
  createTeam,
} from "../team-admin.ts";
import { Failure } from "./entry.tsx";
import { SettingsHeader } from "./settings-nav.tsx";
import { Failed, Loading } from "./states.tsx";
import { TextField, focusFirstRefused } from "./text-field.tsx";

const route = getRouteApi("/settings/teams");

/**
 * The top of a teams page: with the way between the settings for whoever is
 * shown them, and the title alone for any other member.
 */
export function TeamsHeader(props: {
  title: ReactNode;
  description?: string;
  settings: boolean;
  children?: ReactNode;
}) {
  const header = (actions: ReactNode) => (
    <PageHeader title={props.title} description={props.description}>
      {actions}
    </PageHeader>
  );
  if (!props.settings) return header(props.children);
  return <SettingsHeader actions={props.children} header={header} />;
}

/** The names of a team's leads, in the locale's list form; "No lead". */
export function leadNames(
  t: TFunction,
  locale: string,
  leadIds: readonly string[],
  people: ReadonlyMap<string, string>,
): string {
  if (leadIds.length === 0) return t("app.teams.no_lead");
  const names = leadIds.map(
    (userId) => people.get(userId)?.trim() || t("app.access.member"),
  );
  return new Intl.ListFormat(locale, { type: "conjunction" }).format(names);
}

/** The form that creates a team: its name and an optional description. */
export function TeamForm(props: {
  title: string;
  description: string;
  submit: string;
  initial: { name: string; description: string };
  onSave: (input: { name: string; description: string }) => Promise<void>;
}) {
  const { t } = useTranslation();
  const [failure, setFailure] = useState<unknown>(null);
  const element = useRef<HTMLFormElement>(null);
  const form = useForm({
    defaultValues: props.initial,
    validators: {
      onSubmit: ({ value }) =>
        checkForm(teamRoutes.createTeam.schema.body, {
          name: value.name,
          ...(value.description.trim()
            ? { description: value.description }
            : {}),
        }),
    },
    onSubmitInvalid: ({ formApi }) =>
      focusFirstRefused(element.current, formApi, ["name", "description"]),
    onSubmit: async ({ value }) => {
      setFailure(null);
      try {
        await props.onSave({
          name: value.name.trim(),
          description: value.description.trim(),
        });
      } catch (error) {
        setFailure(error);
      }
    },
  });
  return (
    <form
      ref={element}
      noValidate
      className="flex flex-col gap-6"
      onSubmit={(event) => {
        event.preventDefault();
        void form.handleSubmit();
      }}
    >
      <DialogHeader>
        <DialogTitle>{props.title}</DialogTitle>
        <DialogDescription>{props.description}</DialogDescription>
      </DialogHeader>
      {failure ? <Failure>{errorMessage(t, failure)}</Failure> : null}
      <FieldGroup>
        <form.Field name="name">
          {(field) => (
            <TextField
              field={field}
              label={t("app.teams.name")}
              autoComplete="off"
              autoFocus
            />
          )}
        </form.Field>
        <form.Field name="description">
          {(field) => (
            <TextField
              field={field}
              label={t("app.teams.about")}
              description={t("app.teams.about.hint")}
              autoComplete="off"
            />
          )}
        </form.Field>
      </FieldGroup>
      <form.Subscribe selector={(state) => state.isSubmitting}>
        {(submitting) => (
          <DialogFooter>
            <DialogClose
              disabled={submitting}
              render={<Button type="button" variant="secondary" />}
            >
              {t("app.members.cancel")}
            </DialogClose>
            <Button type="submit" disabled={submitting} aria-busy={submitting}>
              {props.submit}
            </Button>
          </DialogFooter>
        )}
      </form.Subscribe>
    </form>
  );
}

/** What the list page shows, as its loader reads it. */
export interface TeamsPageData {
  teams: TeamSummary[];
  filter: TeamFilter;
  /** Every member of the organization by id: names only. */
  people: ReadonlyMap<string, string>;
}

function TeamLink(props: { team: TeamSummary; className?: string }) {
  return (
    <Link
      to="/settings/teams/$teamId"
      params={{ teamId: props.team.id }}
      className={
        props.className ?? "font-medium underline-offset-4 hover:underline"
      }
    >
      <bdi className="min-inline-0 truncate rtl:text-end">
        {props.team.name}
      </bdi>
    </Link>
  );
}

/**
 * The teams in a table, or below 1024px one card each. `onCreate` rejects
 * with the server's answer, which the form shows.
 */
export function TeamList(props: {
  data: TeamsPageData;
  /** Whether the caller may create teams: an owner or admin. */
  canManage: boolean;
  /** Whether the caller reaches it from the settings: owners and admins. */
  settings: boolean;
  onFilter: (filter: TeamFilter) => void;
  onCreate: (input: { name: string; description: string }) => Promise<void>;
}) {
  const { t } = useTranslation();
  const locale = useLocale();
  const small = useSmallScreen();
  const createReason = useId();
  const filterLabel = useId();
  const [creating, setCreating] = useState({ open: false, turn: 0 });
  const opener = useRef<HTMLElement | null>(null);
  const { teams, filter, people } = props.data;
  const leads = (team: TeamSummary) =>
    leadNames(t, locale, team.leadIds, people);
  const count = (team: TeamSummary) =>
    t("app.teams.members", { count: team.memberCount });
  return (
    <>
      <TeamsHeader
        title={t("app.teams.title")}
        description={t("app.teams.description")}
        settings={props.settings}
      >
        <Button
          disabled={!props.canManage}
          {...(props.canManage ? {} : { "aria-describedby": createReason })}
          onClick={(event) => {
            opener.current = event.currentTarget;
            setCreating(({ turn }) => ({ open: true, turn: turn + 1 }));
          }}
        >
          <PlusIcon aria-hidden="true" />
          {t("app.teams.create")}
        </Button>
        {props.canManage ? null : (
          <p id={createReason} className="text-xs text-muted-foreground">
            {t("app.teams.reason.manage")}
          </p>
        )}
      </TeamsHeader>
      <div className="flex flex-col gap-2">
        <span id={filterLabel} className="sr-only">
          {t("app.teams.filter")}
        </span>
        <SegmentedControl
          aria-labelledby={filterLabel}
          value={filter}
          onValueChange={(value) => props.onFilter(value as TeamFilter)}
          className="grid grid-cols-2 self-start"
        >
          <SegmentedControlItem value="active">
            {t("app.teams.filter.active")}
          </SegmentedControlItem>
          <SegmentedControlItem value="archived">
            {t("app.teams.filter.archived")}
          </SegmentedControlItem>
        </SegmentedControl>
      </div>
      {teams.length === 0 ? (
        <EmptyState
          title={t(
            filter === "archived"
              ? "app.teams.none.archived"
              : "app.teams.none",
          )}
          description={
            filter === "archived"
              ? t("app.teams.none.archived.description")
              : t(
                  props.canManage
                    ? "app.teams.none.description"
                    : "app.teams.none.member",
                )
          }
        />
      ) : small ? (
        <ItemGroup role="list" aria-label={t("app.teams.title")}>
          {teams.map((team) => (
            <Item key={team.id} role="listitem">
              <ItemContent>
                <ItemTitle className="flex">
                  <TeamLink team={team} className="flex min-inline-0" />
                </ItemTitle>
                <ItemDescription>
                  <bdi className="block truncate rtl:text-end">
                    {leads(team)}
                  </bdi>
                </ItemDescription>
                <ItemDescription>
                  {team.archivedAt === null
                    ? count(team)
                    : `${count(team)}${t("app.items.list.separator")}${t("app.teams.archived")}`}
                </ItemDescription>
              </ItemContent>
            </Item>
          ))}
        </ItemGroup>
      ) : (
        <Table aria-label={t("app.teams.title")}>
          <TableHeader>
            <TableRow>
              <TableHead scope="col">{t("app.teams.name")}</TableHead>
              <TableHead scope="col">{t("app.teams.leads")}</TableHead>
              <TableHead scope="col">{t("app.teams.size")}</TableHead>
              <TableHead scope="col">
                <span className="sr-only">{t("app.workspaces.status")}</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {teams.map((team) => (
              <TableRow key={team.id}>
                <TableCell>
                  <TeamLink team={team} />
                </TableCell>
                <TableCell
                  className={
                    team.leadIds.length === 0 ? "text-muted-foreground" : ""
                  }
                >
                  <bdi>{leads(team)}</bdi>
                </TableCell>
                <TableCell className="text-muted-foreground">
                  {count(team)}
                </TableCell>
                <TableCell>
                  {team.archivedAt === null ? null : (
                    <Badge>{t("app.teams.archived")}</Badge>
                  )}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
      <Dialog
        open={creating.open}
        onOpenChange={(open) => {
          if (!open) setCreating(({ turn }) => ({ open: false, turn }));
        }}
      >
        <DialogContent finalFocus={opener}>
          <TeamForm
            key={creating.turn}
            title={t("app.teams.create.title")}
            description={t("app.teams.create.description")}
            submit={t("app.teams.create")}
            initial={{ name: "", description: "" }}
            onSave={async (input) => {
              await props.onCreate(input);
              setCreating(({ turn }) => ({ open: false, turn }));
            }}
          />
        </DialogContent>
      </Dialog>
    </>
  );
}

/** The list page, with a new team sent to the server and then opened. */
export function TeamsPage() {
  const data = route.useLoaderData();
  const { api, role } = route.useRouteContext();
  const navigate = useNavigate();
  const router = useRouter();
  const settings = useSettingsTabs().length > 0;
  if (!api) return null;
  return (
    <TeamList
      data={data}
      canManage={isAdmin(role)}
      settings={settings}
      onFilter={(filter) => {
        void navigate({
          to: "/settings/teams",
          search: filter === "archived" ? { archived: true } : {},
        });
      }}
      onCreate={async ({ name, description }) => {
        const created: TeamDetail = await createTeam(api, {
          name,
          ...(description ? { description } : {}),
        });
        await router.invalidate();
        await navigate({
          to: "/settings/teams/$teamId",
          params: { teamId: created.team.id },
        });
      }}
    />
  );
}

function Header() {
  const { t } = useTranslation();
  const settings = useSettingsTabs().length > 0;
  return (
    <TeamsHeader
      title={t("app.teams.title")}
      description={t("app.teams.description")}
      settings={settings}
    />
  );
}

export function TeamsLoading() {
  return (
    <>
      <Header />
      <Loading />
    </>
  );
}

export function TeamsFailed({ error }: ErrorComponentProps) {
  return (
    <>
      <Header />
      <Failed error={error} />
    </>
  );
}
