// A workspace's members, teams, workflow settings and history (#105), for
// owners, admins and those who hold `workspace.members.manage` there: add a
// member of the organization with a role, change a member's role, remove one.
// What the caller may not do is shown turned off with its reason, from the
// flags the server sends with the list (decision 3), never hidden.
import {
  type AccessHistoryPage,
  WORKFLOW_PERMISSIONS,
  type WorkflowMode,
} from "@mediaapp/shared";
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
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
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
  useSmallScreen,
} from "@mediaapp/ui";
import {
  type ErrorComponentProps,
  getRouteApi,
  useRouter,
} from "@tanstack/react-router";
import { ChevronDownIcon, EllipsisIcon, UserPlusIcon } from "lucide-react";
import {
  type ReactNode,
  type Ref,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import { ApiError } from "../api.ts";
import { errorMessage } from "../explain.ts";
import { Choice, NONE } from "../items/choice.tsx";
import { isAdmin } from "../module-admin.ts";
import { SessionRefresh } from "../refresh.ts";
import type { TeamSummary } from "../team-admin.ts";
import { type TypeSetting, setTypeSetting } from "../workflow-admin.ts";
import {
  type MemberOffer,
  type RoleOffer,
  type Unavailable,
  type Workspace,
  type WorkspaceMember,
  type WorkspaceMembers,
  addWorkspaceMember,
  addWorkspaceTeam,
  afterTeamRemoved,
  changeWorkspaceMember,
  changeWorkspaceTeam,
  defaultRole,
  memberOffer,
  removeWorkspaceMember,
  removeWorkspaceTeam,
  roleName,
  roleOffers,
  shownRole,
  workspaceHistory,
  workspaceName,
} from "../workspace-admin.ts";
import { HistoryList } from "./access-history.tsx";
import { Failure } from "./entry.tsx";
import { RoleItems } from "./role-items.tsx";
import { SettingsHeader } from "./settings-nav.tsx";
import { WorkspaceTeams } from "./workspace-teams.tsx";
import { WorkspaceWorkflows } from "./workspace-workflows.tsx";
import { Failed, Loading } from "./states.tsx";

const route = getRouteApi("/settings/workspaces/$number");

/** The top of the page. */
function Header(props: {
  title: string;
  description?: string;
  children?: ReactNode;
}) {
  const header = (actions: ReactNode) => (
    <PageHeader
      // A name is cut at its own end, whichever way it is written.
      title={<bdi className="block truncate rtl:text-end">{props.title}</bdi>}
      description={props.description}
    >
      {actions}
    </PageHeader>
  );
  return <SettingsHeader actions={props.children} header={header} />;
}

/** Everything the page shows, as its loader reads it. */
export interface WorkspacePageData {
  workspace: Workspace;
  members: WorkspaceMembers;
  /** Every member of the organization by id: names only. */
  people: ReadonlyMap<string, string>;
  /** Every team of the organization, archived ones too. */
  teams: readonly TeamSummary[];
  history: AccessHistoryPage;
  /** How each item type uses its workflow there. */
  workflows: readonly TypeSetting[];
  /**
   * Whether it is the organization's only open workspace, which everyone
   * belongs to and no one is removed from.
   */
  only: boolean;
}

/** The sentence for why something is turned off. */
function reasonText(t: TFunction, reason: Unavailable): string {
  return t(`app.workspace.reason.${reason}`);
}

/**
 * The reason shown under a member's role: one line for both actions when
 * the member's role is beyond the caller's; their own role otherwise.
 */
function rowReason(offer: MemberOffer, label: boolean): Unavailable | null {
  if (offer.remove === "through_team") return "through_team";
  if (offer.change === "stronger" || offer.remove === "stronger") {
    return "stronger";
  }
  return offer.change === "own_role" && !label ? "own_role" : null;
}

/** What a row needs to show a member and act on them. */
interface RowProps {
  member: WorkspaceMember;
  self: boolean;
  offer: MemberOffer;
  offers: readonly RoleOffer[];
  roles: WorkspaceMembers["roles"];
  /** The workspace's teams, for the role each gives. */
  teams: WorkspaceMembers["teams"];
  busy: boolean;
  /** The id of the line that says why no one can be removed. */
  onlyNote: string;
  onRole: (roleId: string, from: HTMLElement | null) => void;
  onRemove: (from: HTMLElement | null) => void;
}

/** The member's role in words: Owner or Admin, or their workspace role. */
function roleLabel(
  t: TFunction,
  member: WorkspaceMember,
  roles: WorkspaceMembers["roles"],
): string {
  const label = shownRole(member);
  return label
    ? t(`app.role.${label}`)
    : member.roleId === null
      ? t("app.workspace.through_only")
      : roleName(
          t,
          roles.find((role) => role.id === member.roleId),
        );
}

/**
 * "Through team <name> · <role>" for each team that gives the member a
 * role there; with "Direct" before them when they also hold one of their
 * own and it is shown as a menu.
 */
function ThroughTeams(props: {
  member: WorkspaceMember;
  roles: WorkspaceMembers["roles"];
  teams: WorkspaceMembers["teams"];
}) {
  const { t } = useTranslation();
  if (props.member.throughTeams.length === 0) return null;
  return (
    <ul className="flex flex-col gap-0.5 text-xs text-muted-foreground">
      {props.member.throughTeams.map(({ teamId, name }) => {
        const roleId = props.teams.find((one) => one.teamId === teamId)?.roleId;
        return (
          <li key={teamId}>
            {t("app.workspace.through", {
              team: `\u2068${name}\u2069`,
              role: `\u2068${roleName(
                t,
                props.roles.find((role) => role.id === roleId),
              )}\u2069`,
            })}
          </li>
        );
      })}
    </ul>
  );
}

function MemberRow(props: RowProps) {
  const { t } = useTranslation();
  const reasonId = useId();
  const menu = useRef<HTMLButtonElement>(null);
  const { member, self, offer, busy } = props;
  const label = shownRole(member);
  const role = roleLabel(t, member, props.roles);
  const reason = rowReason(offer, label !== null);
  const removeReason =
    offer.remove === "only_workspace"
      ? props.onlyNote
      : offer.remove === "stronger" || offer.remove === "through_team"
        ? reasonId
        : undefined;
  return (
    <TableRow>
      <TableCell>
        <span className="flex flex-wrap items-center gap-2 font-medium">
          <bdi>{member.name}</bdi>
          {self ? <Badge>{t("app.members.you")}</Badge> : null}
        </span>
      </TableCell>
      <TableCell>
        <div className="flex flex-col items-start gap-1">
          {member.roleId !== null &&
          !label &&
          member.throughTeams.length > 0 ? (
            <span className="text-xs text-muted-foreground">
              {t("app.workspace.direct")}
            </span>
          ) : null}
          {label || member.roleId === null ? (
            label ? (
              role
            ) : null
          ) : (
            <DropdownMenu>
              <DropdownMenuTrigger
                render={
                  <Button
                    ref={menu}
                    variant="secondary"
                    disabled={busy || offer.change !== null}
                    aria-label={t("app.members.role.change", {
                      name: member.name,
                      role,
                    })}
                    {...(reason ? { "aria-describedby": reasonId } : {})}
                  />
                }
              >
                <bdi>{role}</bdi>
                <ChevronDownIcon aria-hidden="true" />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start">
                <RoleItems
                  offers={props.offers}
                  value={member.roleId}
                  onChoose={(roleId) => props.onRole(roleId, menu.current)}
                />
              </DropdownMenuContent>
            </DropdownMenu>
          )}
          <ThroughTeams
            member={member}
            roles={props.roles}
            teams={props.teams}
          />
          {reason ? (
            <p id={reasonId} className="text-xs text-muted-foreground">
              {reasonText(t, reason)}
            </p>
          ) : null}
        </div>
      </TableCell>
      <TableCell className="text-end">
        <Button
          variant="ghost"
          disabled={busy || offer.remove !== null}
          aria-label={
            self
              ? t("app.workspace.leave")
              : t("app.members.remove.label", { name: member.name })
          }
          {...(removeReason ? { "aria-describedby": removeReason } : {})}
          onClick={(event) => props.onRemove(event.currentTarget)}
        >
          {t(self ? "app.workspace.leave" : "app.members.remove")}
        </Button>
      </TableCell>
    </TableRow>
  );
}

/**
 * A member as a row of the list that stands for the table below 1024px:
 * the name over the role, why an action is off, and one button that opens
 * what can be done in a sheet, the actions that are off included.
 */
function MemberItem(props: RowProps) {
  const { t } = useTranslation();
  const reasonId = useId();
  const menu = useRef<HTMLButtonElement>(null);
  // What was chosen waits until the sheet has gone.
  const chosen = useRef<(() => void) | null>(null);
  const { member, self, offer, busy } = props;
  const label = shownRole(member);
  const reason = rowReason(offer, label !== null);
  const actions = t("app.members.actions.for", { name: member.name });
  return (
    <Item role="listitem">
      <span
        aria-hidden="true"
        className="flex block-10 inline-10 shrink-0 items-center justify-center rounded-full bg-well text-base font-semibold inset-shadow-rim"
      >
        {Array.from(member.name)[0]}
      </span>
      <ItemContent>
        <ItemTitle className="flex">
          <bdi className="min-inline-0 truncate rtl:text-end">
            {member.name}
          </bdi>
          {self ? (
            <span className="shrink-0 font-normal whitespace-pre text-muted-foreground">
              {" · "}
              {t("app.members.you")}
            </span>
          ) : null}
        </ItemTitle>
        <ItemDescription>
          <bdi className="block truncate rtl:text-end">
            {roleLabel(t, member, props.roles)}
          </bdi>
        </ItemDescription>
        <ThroughTeams member={member} roles={props.roles} teams={props.teams} />
        {reason ? (
          <p id={reasonId} className="text-xs text-muted-foreground">
            {reasonText(t, reason)}
          </p>
        ) : null}
      </ItemContent>
      <DropdownMenu
        onOpenChangeComplete={(open) => {
          const next = chosen.current;
          chosen.current = null;
          if (!open) next?.();
        }}
      >
        <DropdownMenuTrigger
          render={
            <Button
              ref={menu}
              variant="ghost"
              size="icon"
              disabled={busy}
              aria-label={actions}
              {...(reason ? { "aria-describedby": reasonId } : {})}
              className="-me-2"
            />
          }
        >
          <EllipsisIcon aria-hidden="true" />
        </DropdownMenuTrigger>
        <DropdownMenuContent aria-label={actions}>
          {label || member.roleId === null ? null : (
            <DropdownMenuGroup>
              <DropdownMenuLabel>
                {offer.change === null
                  ? t("app.members.role")
                  : reasonText(t, offer.change)}
              </DropdownMenuLabel>
              <RoleItems
                offers={props.offers}
                value={member.roleId}
                disabled={offer.change !== null}
                onChoose={(roleId) => {
                  chosen.current = () => props.onRole(roleId, menu.current);
                }}
              />
            </DropdownMenuGroup>
          )}
          {label || member.roleId === null ? null : <DropdownMenuSeparator />}
          <DropdownMenuItem
            variant="destructive"
            disabled={offer.remove !== null}
            onClick={() => {
              chosen.current = () => props.onRemove(menu.current);
            }}
          >
            {self
              ? t("app.workspace.leave")
              : t("app.members.remove.label", { name: member.name })}
          </DropdownMenuItem>
          {/* Said once: the role's reason may already cover removing. */}
          {offer.remove === null ||
          (!label &&
            member.roleId !== null &&
            offer.remove === offer.change) ? null : (
            <DropdownMenuLabel>{reasonText(t, offer.remove)}</DropdownMenuLabel>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    </Item>
  );
}

/** The form that adds a member of the organization with a role. */
function AddMemberForm(props: {
  candidates: readonly { userId: string; name: string }[];
  offers: readonly RoleOffer[];
  onAdd: (userId: string, roleId: string) => Promise<void>;
}) {
  const { t } = useTranslation();
  const [person, setPerson] = useState(NONE);
  const [roleId, setRoleId] = useState(defaultRole(props.offers) ?? NONE);
  const [missing, setMissing] = useState(false);
  const [failure, setFailure] = useState<unknown>(null);
  const [sending, setSending] = useState(false);
  const missingId = useId();
  const role = props.offers.find((offer) => offer.role.id === roleId)?.role;
  return (
    <form
      noValidate
      className="flex flex-col gap-6"
      onSubmit={(event) => {
        event.preventDefault();
        if (person === NONE) {
          setMissing(true);
          return;
        }
        setFailure(null);
        setSending(true);
        props
          .onAdd(person, roleId)
          .catch((error: unknown) => setFailure(error))
          .finally(() => setSending(false));
      }}
    >
      <DialogHeader>
        <DialogTitle>{t("app.workspace.add.title")}</DialogTitle>
        <DialogDescription>
          {t("app.workspace.add.description")}
        </DialogDescription>
      </DialogHeader>
      {failure ? <Failure>{errorMessage(t, failure)}</Failure> : null}
      <div className="flex flex-col gap-2">
        <Choice
          label={t("app.workspace.add.person")}
          none={t("app.workspace.add.choose")}
          value={person}
          options={props.candidates.map(({ userId, name }) => ({
            value: userId,
            label: name,
          }))}
          onChange={(value) => {
            setPerson(value);
            setMissing(false);
          }}
        />
        {missing ? (
          <p
            id={missingId}
            role="alert"
            className="ps-4 text-sm text-destructive"
          >
            {t("app.workspace.add.missing")}
          </p>
        ) : null}
      </div>
      <div className="flex flex-col gap-2">
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <Button
                type="button"
                variant="secondary"
                aria-label={`${t("app.members.role")}: ${roleName(t, role)}`}
                className="max-inline-full self-start"
              />
            }
          >
            <span className="text-muted-foreground">
              {t("app.members.role")}
            </span>
            <bdi className="min-inline-0 truncate">{roleName(t, role)}</bdi>
            <ChevronDownIcon aria-hidden="true" />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start">
            <DropdownMenuGroup>
              <DropdownMenuLabel>{t("app.members.role")}</DropdownMenuLabel>
              <RoleItems
                offers={props.offers}
                value={roleId}
                onChoose={setRoleId}
              />
            </DropdownMenuGroup>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      <DialogFooter>
        <DialogClose
          disabled={sending}
          render={<Button type="button" variant="secondary" />}
        >
          {t("app.members.cancel")}
        </DialogClose>
        <Button type="submit" disabled={sending} aria-busy={sending}>
          {t("app.workspace.add.submit")}
        </Button>
      </DialogFooter>
    </form>
  );
}

/** Whether focus can be put back on an element: it is there and enabled. */
function usable(element: HTMLElement | null): element is HTMLElement {
  return (
    element !== null && element.isConnected && !element.matches(":disabled")
  );
}

/**
 * The workspace's members, the way to add one, and its history. Each
 * handler rejects with what the server answered; the page shows the
 * refusal.
 */
export function WorkspaceMemberList(props: {
  data: WorkspacePageData;
  viewerId: string;
  onAdd: (userId: string, roleId: string) => Promise<void>;
  onChangeRole: (userId: string, roleId: string) => Promise<void>;
  onRemove: (userId: string) => Promise<void>;
  onAddTeam: (teamId: string, roleId: string) => Promise<void>;
  onChangeTeamRole: (teamId: string, roleId: string) => Promise<void>;
  onRemoveTeam: (teamId: string) => Promise<void>;
  /** Whether the viewer can turn a workflow on. */
  canTurnOn: boolean;
  onSetWorkflow: (typeId: string, mode: WorkflowMode) => Promise<void>;
  onMoreHistory: (cursor: string) => Promise<AccessHistoryPage>;
}) {
  const { t } = useTranslation();
  const small = useSmallScreen();
  const onlyNote = useId();
  const addReason = useId();
  const historyHeading = useId();
  const { workspace, members, people, only } = props.data;
  const name = workspaceName(t, workspace);
  const offers = roleOffers(members.roles, members.assignableRoleIds);
  // Someone there only through a team can still be added in their own
  // right.
  const inside = new Set(
    members.members
      .filter((member) => member.roleId !== null)
      .map((member) => member.userId),
  );
  const candidates = [...people]
    .filter(([userId]) => !inside.has(userId))
    // A blank name still stands for someone who can be added.
    .map(([userId, person]) => ({
      userId,
      name: person.trim() ? person : t("app.access.member"),
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
  const addBlocked =
    candidates.length === 0
      ? "nobody"
      : members.assignableRoleIds.length === 0
        ? "no_role"
        : null;
  const [failure, setFailure] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [removing, setRemoving] = useState<WorkspaceMember | null>(null);
  const [asked, setAsked] = useState<WorkspaceMember | null>(null);
  const [adding, setAdding] = useState({ open: false, turn: 0 });
  const opener = useRef<HTMLElement | null>(null);
  const list = useRef<HTMLElement>(null);
  // Focus is put back where it was lost, once the change has ended and its
  // button is enabled again; to the list when the button is gone.
  const ran = useRef(false);
  useEffect(() => {
    if (busy || !ran.current) return;
    ran.current = false;
    const active = document.activeElement;
    if (active && active !== document.body && active !== list.current) return;
    const target = usable(opener.current) ? opener.current : list.current;
    target?.focus();
  });
  const run = (step: () => Promise<void>) => {
    setFailure(null);
    setBusy(true);
    ran.current = true;
    step()
      .catch((error: unknown) => setFailure(error))
      .finally(() => setBusy(false));
  };
  const rows = members.members.map((member) => ({
    member,
    self: member.userId === props.viewerId,
    offer: memberOffer(member, props.viewerId, only),
  }));
  const row = ({ member, self, offer }: (typeof rows)[number]): RowProps => ({
    member,
    self,
    offer,
    offers,
    roles: members.roles,
    teams: members.teams,
    busy,
    onlyNote,
    onRole: (roleId, from) => {
      opener.current = from;
      run(() => props.onChangeRole(member.userId, roleId));
    },
    onRemove: (from) => {
      opener.current = from;
      setAsked(member);
      setRemoving(member);
    },
  });
  const leaving = asked?.userId === props.viewerId;
  return (
    <>
      <Header
        title={name}
        description={t("app.workspaces.number", { number: workspace.number })}
      >
        <Button
          disabled={addBlocked !== null}
          {...(addBlocked ? { "aria-describedby": addReason } : {})}
          onClick={(event) => {
            opener.current = event.currentTarget;
            setAdding(({ turn }) => ({ open: true, turn: turn + 1 }));
          }}
        >
          <UserPlusIcon aria-hidden="true" />
          {t("app.workspace.add")}
        </Button>
        {addBlocked ? (
          <p id={addReason} className="text-xs text-muted-foreground">
            {t(`app.workspace.add.${addBlocked}`)}
          </p>
        ) : null}
      </Header>
      {workspace.archived ? (
        <p className="text-sm text-muted-foreground">
          {t("app.workspace.archived")}
        </p>
      ) : null}
      {only ? (
        <p id={onlyNote} className="text-sm text-muted-foreground">
          {t("app.workspace.reason.only_workspace")}
        </p>
      ) : null}
      {failure ? <Failure>{errorMessage(t, failure)}</Failure> : null}
      {small ? (
        <ItemGroup
          ref={list as Ref<HTMLDivElement>}
          role="list"
          aria-label={t("app.members.title")}
          tabIndex={-1}
          aria-busy={busy}
        >
          {rows.map((one) => (
            <MemberItem key={one.member.userId} {...row(one)} />
          ))}
        </ItemGroup>
      ) : (
        <Table
          ref={list as Ref<HTMLTableElement>}
          aria-label={t("app.members.title")}
          tabIndex={-1}
          aria-busy={busy}
        >
          <TableHeader>
            <TableRow>
              <TableHead scope="col">{t("app.members.name")}</TableHead>
              <TableHead scope="col">{t("app.members.role")}</TableHead>
              <TableHead scope="col">
                <span className="sr-only">{t("app.members.actions")}</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((one) => (
              <MemberRow key={one.member.userId} {...row(one)} />
            ))}
          </TableBody>
        </Table>
      )}
      <WorkspaceTeams
        workspaceName={name}
        members={members}
        offers={offers}
        teams={props.data.teams}
        busy={busy}
        opener={opener}
        run={run}
        onAdd={props.onAddTeam}
        onChangeRole={props.onChangeTeamRole}
        onRemove={props.onRemoveTeam}
      />
      <WorkspaceWorkflows
        settings={props.data.workflows}
        canTurnOn={props.canTurnOn}
        onSet={props.onSetWorkflow}
      />
      <section aria-labelledby={historyHeading} className="flex flex-col gap-3">
        <h2 id={historyHeading} className="text-base font-semibold">
          {t("app.workspace.history")}
        </h2>
        <HistoryList
          page={props.data.history}
          names={{
            people,
            roles: members.roles,
            workspaces: [workspace],
            teams: new Map(
              props.data.teams.map(({ id, name: team }) => [id, team] as const),
            ),
            types: props.data.workflows.map(({ type }) => type),
            viewerId: props.viewerId,
          }}
          withSubject={false}
          onMore={props.onMoreHistory}
        />
      </section>
      <Dialog
        open={removing !== null}
        onOpenChange={(open) => {
          if (!open) setRemoving(null);
        }}
      >
        <DialogContent
          finalFocus={() => (usable(opener.current) ? opener.current : false)}
        >
          <DialogHeader>
            <DialogTitle>
              {leaving
                ? t("app.workspace.leave.title", { workspace: name })
                : t("app.workspace.remove.title", {
                    name: asked?.name ?? "",
                    workspace: name,
                  })}
            </DialogTitle>
            <DialogDescription>
              {t(
                leaving
                  ? "app.workspace.leave.description"
                  : "app.workspace.remove.description",
              )}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <DialogClose render={<Button variant="secondary" />}>
              {t("app.members.cancel")}
            </DialogClose>
            <Button
              variant="destructive"
              onClick={() => {
                const member = removing;
                setRemoving(null);
                if (member) run(() => props.onRemove(member.userId));
              }}
            >
              {t(leaving ? "app.workspace.leave" : "app.members.remove")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <Dialog
        open={adding.open}
        onOpenChange={(open) => {
          if (!open) setAdding(({ turn }) => ({ open: false, turn }));
        }}
      >
        <DialogContent finalFocus={opener}>
          <AddMemberForm
            key={adding.turn}
            candidates={candidates}
            offers={offers}
            onAdd={async (userId, roleId) => {
              await props.onAdd(userId, roleId);
              setAdding(({ turn }) => ({ open: false, turn }));
            }}
          />
        </DialogContent>
      </Dialog>
    </>
  );
}

/** The page: the list, with its changes sent to the server. */
export function WorkspacePage() {
  const data = route.useLoaderData();
  const { api, user, role, permissions } = route.useRouteContext();
  const router = useRouter();
  const refresh = useContext(SessionRefresh);
  if (!api || !user) return null;
  const { number } = data.workspace;
  const admin = isAdmin(role);
  // A refusal may come from a list that is out of date: it is read again
  // while the refusal is shown.
  const refused = (error: unknown): never => {
    if (error instanceof ApiError && error.status !== 0) {
      void router.invalidate();
    }
    throw error;
  };
  return (
    <WorkspaceMemberList
      // Another workspace's page starts anew: a refusal is about this one.
      key={number}
      data={data}
      viewerId={user.id}
      onAdd={async (userId, roleId) => {
        await addWorkspaceMember(api, number, userId, roleId).catch(refused);
        await router.invalidate();
      }}
      onChangeRole={async (userId, roleId) => {
        await changeWorkspaceMember(api, number, userId, roleId).catch(refused);
        await router.invalidate();
      }}
      onRemove={async (userId) => {
        await removeWorkspaceMember(api, number, userId).catch(refused);
        // Someone who leaves a workspace they are not an owner or admin
        // of no longer has its page, nor what it gave them.
        if (userId === user.id && !admin) {
          await router.navigate({ to: "/", replace: true });
          await refresh?.();
          return;
        }
        await router.invalidate();
      }}
      onAddTeam={async (teamId, roleId) => {
        await addWorkspaceTeam(api, number, teamId, roleId).catch(refused);
        await router.invalidate();
      }}
      onChangeTeamRole={async (teamId, roleId) => {
        await changeWorkspaceTeam(api, number, teamId, roleId).catch(refused);
        await router.invalidate();
      }}
      onRemoveTeam={async (teamId) => {
        const next = afterTeamRemoved(data.members, user.id, teamId, role);
        await removeWorkspaceTeam(api, number, teamId).catch(refused);
        // A team the caller is in gave them some of what the session
        // holds; without it they may not open the workspace at all.
        if (next === "leave") {
          await router.navigate({ to: "/", replace: true });
          await refresh?.();
          return;
        }
        if (next === "refresh") await refresh?.();
        await router.invalidate();
      }}
      canTurnOn={permissions.includes(WORKFLOW_PERMISSIONS.manage)}
      onSetWorkflow={async (typeId, mode) => {
        await setTypeSetting(api, number, typeId, mode).catch(refused);
        await router.invalidate();
      }}
      onMoreHistory={(cursor) => workspaceHistory(api, number, cursor)}
    />
  );
}

export function WorkspaceLoading() {
  const { t } = useTranslation();
  return (
    <>
      <PageHeader title={t("app.workspaces.title")} />
      <Loading />
    </>
  );
}

export function WorkspaceFailed({ error }: ErrorComponentProps) {
  const { t } = useTranslation();
  return (
    <>
      <PageHeader title={t("app.workspaces.title")} />
      <Failed error={error} />
    </>
  );
}
