// An organization's workspaces (#105): the list for its owners and admins,
// a workspace's members for those who may manage them, and the access
// history. A workspace is named by its number in addresses and requests;
// its id is never shown.
import {
  type Role,
  type AccessHistoryEntry,
  type AccessHistoryPage,
  type ItemListEntry,
  type VisibleWorkspace,
  WORKFLOW_MODES,
  type WorkspaceMember,
  type WorkspaceTeam,
  workspaceRoutes,
} from "@mediaapp/shared";
import type { TFunction } from "i18next";
import type { Api } from "./api.ts";
import { entryName } from "./items/data.ts";
import { isAdmin } from "./module-admin.ts";

export type Workspace = VisibleWorkspace;
export type { WorkspaceMember, WorkspaceTeam };

/** A workspace role as the members page names it. */
export interface RoleSummary {
  id: string;
  key: string | null;
  name: string | null;
}

/**
 * A workspace's people and teams, its open roles, and those the caller may
 * give.
 */
export interface WorkspaceMembers {
  members: WorkspaceMember[];
  teams: WorkspaceTeam[];
  roles: RoleSummary[];
  assignableRoleIds: string[];
}

/** Every workspace, archived ones too, in their order. */
export async function listWorkspaces(api: Api): Promise<Workspace[]> {
  const { workspaces } = await api(workspaceRoutes.listWorkspaces);
  return workspaces;
}

export function createWorkspace(api: Api, name: string): Promise<Workspace> {
  return api(workspaceRoutes.createWorkspace, { body: { name } });
}

/** Renames, archives or restores the workspace numbered `number`. */
export function updateWorkspace(
  api: Api,
  number: number,
  change: { name?: string; archived?: boolean },
): Promise<Workspace> {
  return api(workspaceRoutes.updateWorkspace, {
    params: { number: String(number) },
    body: change,
  });
}

export function listWorkspaceMembers(
  api: Api,
  number: number,
): Promise<WorkspaceMembers> {
  return api(workspaceRoutes.listWorkspaceMembers, {
    params: { number: String(number) },
  });
}

export async function addWorkspaceMember(
  api: Api,
  number: number,
  userId: string,
  roleId: string,
): Promise<void> {
  await api(workspaceRoutes.addWorkspaceMember, {
    params: { number: String(number) },
    body: { userId, roleId },
  });
}

export async function changeWorkspaceMember(
  api: Api,
  number: number,
  userId: string,
  roleId: string,
): Promise<void> {
  await api(workspaceRoutes.changeWorkspaceMember, {
    params: { number: String(number), userId },
    body: { roleId },
  });
}

/** Adds a team to the workspace with a role (#103). */
export async function addWorkspaceTeam(
  api: Api,
  number: number,
  teamId: string,
  roleId: string,
): Promise<void> {
  await api(workspaceRoutes.addWorkspaceTeam, {
    params: { number: String(number) },
    body: { teamId, roleId },
  });
}

export async function changeWorkspaceTeam(
  api: Api,
  number: number,
  teamId: string,
  roleId: string,
): Promise<void> {
  await api(workspaceRoutes.changeWorkspaceTeam, {
    params: { number: String(number), teamId },
    body: { roleId },
  });
}

export async function removeWorkspaceTeam(
  api: Api,
  number: number,
  teamId: string,
): Promise<void> {
  await api(workspaceRoutes.removeWorkspaceTeam, {
    params: { number: String(number), teamId },
  });
}

/** Removes a member. With one's own id, it is how one leaves. */
export async function removeWorkspaceMember(
  api: Api,
  number: number,
  userId: string,
): Promise<void> {
  await api(workspaceRoutes.removeWorkspaceMember, {
    params: { number: String(number), userId },
  });
}

/** A page of the workspace's access history, newest first. */
export function workspaceHistory(
  api: Api,
  number: number,
  cursor?: string,
): Promise<AccessHistoryPage> {
  return api(workspaceRoutes.workspaceHistory, {
    params: { number: String(number) },
    query: cursor === undefined ? {} : { cursor },
  });
}

/** What the full access history is narrowed to. */
export interface AccessFilter {
  /** A workspace's number. */
  workspace?: number;
  /** A workspace role's id. */
  role?: string;
}

/** A page of the organization's access history, newest first. */
export function accessHistory(
  api: Api,
  filter: AccessFilter,
  cursor?: string,
): Promise<AccessHistoryPage> {
  return api(workspaceRoutes.listAccessHistory, {
    query: {
      ...(filter.workspace === undefined
        ? {}
        : { workspace: String(filter.workspace) }),
      ...(filter.role === undefined ? {} : { role: filter.role }),
      ...(cursor === undefined ? {} : { cursor }),
    },
  });
}

/** A workspace's or a role's name: as written, or its starting name. */
function listName(
  t: TFunction,
  kind: "workspace" | "role",
  entry: { key: string | null; name: string | null },
): string {
  if (entry.name !== null) return entry.name;
  if (entry.key === null) return "";
  const key = `app.workspaces.${kind}.${entry.key}`;
  const translated = t(key);
  return translated === key ? entry.key : translated;
}

/** A workspace's name. Workspace 0 keeps its starting name until renamed. */
export function workspaceName(
  t: TFunction,
  workspace: Pick<Workspace, "key" | "name">,
): string {
  return listName(t, "workspace", workspace);
}

/** A workspace role's name: Manager, Contributor, Reviewer, or as written. */
export function roleName(t: TFunction, role: RoleSummary | undefined): string {
  return role ? listName(t, "role", role) : t("app.workspaces.role.archived");
}

/** Workspace 0 is never archived: it has no archive action. */
export function archivable(workspace: Pick<Workspace, "number">): boolean {
  return workspace.number !== 0;
}

/**
 * Whether one workspace is open: then every member belongs to it and no one
 * can be removed from it.
 */
export function onlyOneOpen(workspaces: readonly Workspace[]): boolean {
  return workspaces.filter((workspace) => !workspace.archived).length < 2;
}

/**
 * The one workspace left open once `archiving` is archived, or undefined
 * when several are. The server then adds every member of the organization
 * who is not in it yet, as contributor, and restoring takes no one out.
 */
export function leftOpenAlone(
  workspaces: readonly Workspace[],
  archiving: Workspace,
): Workspace | undefined {
  const [left, ...others] = workspaces.filter(
    (one) => !one.archived && one.number !== archiving.number,
  );
  return others.length === 0 ? left : undefined;
}

/**
 * Whether the server says no one leaves the workspace: the caller may
 * always remove themselves, except from the organization's only open
 * workspace, where `canRemove` is false for everyone. This is how a member
 * manager, who sees only their own workspaces, knows it.
 */
export function noOneLeaves(
  members: readonly Pick<WorkspaceMember, "userId" | "roleId" | "canRemove">[],
  viewerId: string | undefined,
): boolean {
  // Someone there only through a team is never removed here, wherever.
  return members.some(
    (member) =>
      member.userId === viewerId && member.roleId !== null && !member.canRemove,
  );
}

/**
 * Why something is offered but cannot be used, which the page says next to
 * it: one's own role, a member whose role holds permissions the caller does
 * not, the only workspace, which no one leaves, or someone who is there
 * only through a team, who is removed by changing the team.
 */
export type Unavailable =
  "own_role" | "stronger" | "only_workspace" | "through_team";

/** What the caller can do about a member; `null` where they can. */
export interface MemberOffer {
  change: Unavailable | null;
  remove: Unavailable | null;
}

/**
 * What the page offers for `member`, from the flags the server sent with
 * the list. Nothing is hidden: what cannot be used is shown turned off with
 * its reason.
 */
export function memberOffer(
  member: Pick<
    WorkspaceMember,
    "userId" | "roleId" | "canChange" | "canRemove"
  >,
  viewerId: string,
  onlyWorkspace: boolean,
): MemberOffer {
  if (member.roleId === null) {
    return { change: "through_team", remove: "through_team" };
  }
  const self = member.userId === viewerId;
  return {
    change: member.canChange ? null : self ? "own_role" : "stronger",
    remove: onlyWorkspace
      ? "only_workspace"
      : member.canRemove
        ? null
        : "stronger",
  };
}

/**
 * Why a team's role cannot be changed or the team removed: it is archived
 * (it gives nothing; it can still be removed), the caller is in it, or its
 * role holds permissions the caller does not.
 */
export type TeamUnavailable = "archived" | "own_team" | "stronger";

/** What the caller can do about a team in the workspace. */
export interface TeamOffer {
  change: TeamUnavailable | null;
  remove: TeamUnavailable | null;
}

/**
 * What the page offers for `team`, from the server's flags. A role within
 * the caller's is always removable, so a team that can be removed but not
 * changed, and is not archived, is one the caller is in (decision 11).
 */
export function teamOffer(
  team: Pick<WorkspaceTeam, "archived" | "canChange" | "canRemove">,
): TeamOffer {
  const remove = team.canRemove ? null : "stronger";
  if (team.canChange) return { change: null, remove };
  return {
    change: team.archived
      ? "archived"
      : team.canRemove
        ? "own_team"
        : "stronger",
    remove,
  };
}

/**
 * What follows removing team `teamId` from a workspace, for the caller
 * `viewerId` (#103). Owners and admins hold every permission anyway, and a
 * team the caller is not in changes nothing of theirs: the page is read
 * again (`reload`). Otherwise the caller lost what the team gave them: the
 * session is read again (`refresh`), and if nothing else lets them into
 * the workspace, neither a direct role nor another team, they go home
 * (`leave`), as when leaving it.
 */
export function afterTeamRemoved(
  data: Pick<WorkspaceMembers, "members">,
  viewerId: string,
  teamId: string,
  role: Role,
): "reload" | "refresh" | "leave" {
  if (isAdmin(role)) return "reload";
  const self = data.members.find(({ userId }) => userId === viewerId);
  if (!self?.throughTeams.some((team) => team.teamId === teamId)) {
    return "reload";
  }
  const stays =
    self.roleId !== null ||
    self.throughTeams.some((team) => team.teamId !== teamId);
  return stays ? "refresh" : "leave";
}

/** A role on offer, and whether the caller may give it. */
export interface RoleOffer {
  role: RoleSummary;
  allowed: boolean;
}

/** Every open role, each marked as the caller may give it or not. */
export function roleOffers(
  roles: readonly RoleSummary[],
  assignableRoleIds: readonly string[],
): RoleOffer[] {
  const allowed = new Set(assignableRoleIds);
  return roles.map((role) => ({ role, allowed: allowed.has(role.id) }));
}

/**
 * The role a new member gets unless another is chosen: Contributor where
 * the caller may give it, otherwise the first role they may give.
 */
export function defaultRole(offers: readonly RoleOffer[]): string | undefined {
  const allowed = offers.filter((offer) => offer.allowed);
  return (
    allowed.find((offer) => offer.role.key === "contributor") ?? allowed[0]
  )?.role.id;
}

/**
 * What stands for a member's role there: owners and admins hold every
 * workspace permission through their organization role, so it is shown
 * instead of their workspace role.
 */
export function shownRole(
  member: Pick<WorkspaceMember, "organizationRole">,
): "owner" | "admin" | null {
  const { organizationRole } = member;
  return organizationRole === "member" ? null : organizationRole;
}

/** What the history needs to name people, roles, workspaces and teams. */
export interface HistoryNames {
  people: ReadonlyMap<string, string>;
  roles: readonly RoleSummary[];
  workspaces: readonly Workspace[];
  /** Teams by id, archived ones too (#103). */
  teams?: ReadonlyMap<string, string>;
  /** Item types, for a change of how one uses its workflow. */
  types?: readonly ItemListEntry[];
  /**
   * Whether `roles` holds only some roles, as for a team's lead, who reads
   * no list of roles: one missing from it is then "a role", not an
   * archived one.
   */
  someRoles?: boolean;
  viewerId?: string;
}

/**
 * A name inside a sentence, kept apart from the words around it, which may
 * run the other way.
 */
export const isolate = (name: string): string => `\u2068${name}\u2069`;

const text = (value: unknown): string | null =>
  typeof value === "string" ? value : null;

/** A person's name, when they are a member and it says something. */
export function personName(
  names: Pick<HistoryNames, "people">,
  userId: string,
): string | undefined {
  const name = names.people.get(userId);
  return name?.trim() ? name : undefined;
}

/** Who made a change. */
export function actorName(
  t: TFunction,
  actorId: string | null,
  names: HistoryNames,
): string {
  if (actorId === null) return t("app.access.nobody");
  if (actorId === names.viewerId) return t("app.access.you");
  return personName(names, actorId) ?? t("app.access.member");
}

/**
 * One access change in words. `withSubject` names the workspace, role or
 * team it was made to, as the full list does; a workspace's or a team's own
 * history does not.
 */
export function describeChange(
  t: TFunction,
  entry: AccessHistoryEntry,
  names: HistoryNames,
  withSubject: boolean,
): string {
  const { change } = entry;
  const person = (id: unknown) =>
    isolate(personName(names, text(id) ?? "") ?? t("app.access.former"));
  const role = (id: unknown) => {
    const found = names.roles.find((one) => one.id === text(id));
    return isolate(
      found || !names.someRoles
        ? roleName(t, found)
        : t("app.access.role.unknown"),
    );
  };
  const teamName = (id: unknown) =>
    isolate(names.teams?.get(text(id) ?? "") ?? t("app.access.team.unknown"));
  // A team's history names a workspace by id; null for one the viewer
  // cannot open (#105, decision 11).
  const workspaceById = (id: unknown) => {
    const value = text(id);
    if (value === null) return isolate(t("app.workspace.other"));
    const found = names.workspaces.find((one) => one.id === value);
    return isolate(
      found ? workspaceName(t, found) : t("app.access.workspace.unknown"),
    );
  };
  const workspace = names.workspaces.find(
    (one) => one.number === entry.workspaceNumber,
  );
  const subject = isolate(
    entry.subjectType === "organization"
      ? t("app.access.organization")
      : entry.subjectType === "workspace"
        ? workspace
          ? workspaceName(t, workspace)
          : entry.workspaceNumber === null
            ? t("app.access.workspace.unknown")
            : t("app.workspaces.number", { number: entry.workspaceNumber })
        : entry.subjectType === "workspace_role"
          ? role(entry.subjectId)
          : (names.teams?.get(entry.subjectId) ?? t("app.access.team")),
  );
  // A workspace renamed from its starting name had none of its own.
  const renamed = (value: unknown) =>
    isolate(text(value) ?? t("app.workspaces.workspace.default"));
  const written = (value: unknown) => {
    const name = text(value);
    return name === null ? subject : isolate(name);
  };
  const action = text(change["action"]) ?? "";
  const teamSentence = (): string => {
    switch (action) {
      case "team.created":
        return t("app.access.team.created", { name: written(change["name"]) });
      case "team.renamed":
        return t("app.access.team.renamed", {
          from: written(change["from"]),
          to: written(change["to"]),
        });
      case "team.description_changed":
        return t("app.access.team.described");
      case "team.archived":
        return t("app.access.team.archived");
      case "team.restored":
        return t("app.access.team.restored");
      case "member.added":
        return t("app.access.team.member_added", {
          person: person(change["userId"]),
        });
      case "member.removed":
        return t("app.access.team.member_removed", {
          person: person(change["userId"]),
        });
      case "member.lead_set":
        return t("app.access.team.lead_set", {
          person: person(change["userId"]),
        });
      case "member.lead_removed":
        return t("app.access.team.lead_removed", {
          person: person(change["userId"]),
        });
      case "workspace.added":
        return t("app.access.team.workspace_added", {
          workspace: workspaceById(change["workspaceId"]),
          role: role(change["roleId"]),
        });
      case "workspace.role_changed":
        return t("app.access.team.workspace_role_changed", {
          workspace: workspaceById(change["workspaceId"]),
          from: role(change["from"]),
          to: role(change["to"]),
        });
      case "workspace.removed":
        return t("app.access.team.workspace_removed", {
          workspace: workspaceById(change["workspaceId"]),
        });
      default:
        return t("app.access.changed");
    }
  };
  const typeName = (id: unknown) => {
    const found = names.types?.find((one) => one.id === text(id));
    return isolate(
      found ? entryName(t, "type", found) : t("app.access.type.unknown"),
    );
  };
  const mode = (value: unknown) => {
    const known = WORKFLOW_MODES.find((one) => one === value);
    return isolate(known ? t(`app.workspace.workflows.mode.${known}`) : "");
  };
  const sentence = (() => {
    if (entry.subjectType === "team") return teamSentence();
    switch (action) {
      case "workspace.created":
        return t("app.access.workspace.created", {
          name: written(change["name"]),
        });
      case "workspace.renamed":
        return t("app.access.workspace.renamed", {
          from: renamed(change["from"]),
          to: renamed(change["to"]),
        });
      case "workspace.archived":
        return t("app.access.workspace.archived");
      case "workspace.restored":
        return t("app.access.workspace.restored");
      case "member.added":
        return t("app.access.member.added", {
          person: person(change["userId"]),
          role: role(change["roleId"]),
        });
      case "member.role_changed":
        return t("app.access.member.role_changed", {
          person: person(change["userId"]),
          from: role(change["from"]),
          to: role(change["to"]),
        });
      case "member.removed":
        return t("app.access.member.removed", {
          person: person(change["userId"]),
        });
      case "team.added":
        return t("app.access.workspace.team_added", {
          team: teamName(change["teamId"]),
          role: role(change["roleId"]),
        });
      case "team.role_changed":
        return t("app.access.workspace.team_role_changed", {
          team: teamName(change["teamId"]),
          from: role(change["from"]),
          to: role(change["to"]),
        });
      case "team.removed":
        return t("app.access.workspace.team_removed", {
          team: teamName(change["teamId"]),
        });
      case "workflow.mode_changed":
        return t("app.access.workspace.workflow_changed", {
          type: typeName(change["typeId"]),
          from: mode(change["from"]),
          to: mode(change["to"]),
        });
      case "role.created":
        return t("app.access.role.created", {
          name: written(change["name"]),
        });
      case "role.renamed": {
        // A starting role renamed had no name of its own: its starting one.
        const renamedRole = names.roles.find(
          (one) => one.id === entry.subjectId,
        );
        const from = text(change["from"]);
        return t("app.access.role.renamed", {
          from:
            from === null && renamedRole?.key
              ? isolate(roleName(t, { ...renamedRole, name: null }))
              : written(change["from"]),
          to: written(change["to"]),
        });
      }
      case "role.archived":
        return t("app.access.role.archived");
      case "role.restored":
        return t("app.access.role.restored");
      case "primary_owner.changed":
        return t("app.access.primary_owner.changed", {
          person: person(change["to"]),
        });
      case "permissions.changed":
        return t("app.access.role.permissions");
      default:
        return t("app.access.changed");
    }
  })();
  return withSubject
    ? t("app.access.subject", { subject, change: sentence })
    : sentence;
}
