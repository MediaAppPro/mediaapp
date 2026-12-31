import {
  type Bootstrap,
  ITEM_PERMISSIONS,
  type Role,
  type SessionUser,
  type VisibleWorkspace,
  WORKFLOW_PERMISSIONS,
  accountRoutes,
  itemRoutes,
  itemTypeRoutes,
  notificationRoutes,
  profileRoutes,
  workspaceRoutes,
} from "@mediaapp/shared";
import type { WebModule } from "@mediaapp/ui";
import {
  type AnyRoute,
  Outlet,
  type RouterHistory,
  createRootRouteWithContext,
  createRoute,
  createRouter,
  notFound,
  redirect,
  useRouteContext,
} from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { type Api, ApiError } from "./api.ts";
import {
  loadItemDetails,
  loadPeople,
  loadItemList,
  loadLists,
  loadProgrammePage,
  parseItemSearch,
} from "./items/data.ts";
import { ItemFailed, ItemLoading, ItemPage } from "./items/item.tsx";
import { ItemsFailed, ItemsLoading, ItemsPage } from "./items/list.tsx";
import { type ItemPanelSlot, itemPanelsFor } from "./items/panels.tsx";
import {
  ProgrammeFailed,
  ProgrammeLoading,
  ProgrammePage,
  ProgrammesFailed,
  ProgrammesLoading,
  ProgrammesPage,
} from "./items/programmes.tsx";
import { TrashFailed, TrashLoading, TrashPage } from "./items/trash.tsx";
import {
  listInvitations,
  listMembers,
  primaryOwnerName,
} from "./member-admin.ts";
import { isAdmin, listModules } from "./module-admin.ts";
import { type NavigationItem, navigationFor } from "./navigation.ts";
import { type UnreadCount, createUnreadCount } from "./notifications/count.ts";
import {
  type InboxFilter,
  loadInbox,
  parseInboxSearch,
} from "./notifications/data.ts";
import {
  InboxFailed,
  InboxLoading,
  InboxPage,
} from "./notifications/inbox-page.tsx";
import {
  type NotificationKinds,
  notificationKindsFor,
} from "./notifications/kinds.ts";
import {
  NotificationSettingsFailed,
  NotificationSettingsLoading,
  NotificationSettingsPage,
  loadNotificationSettings,
} from "./notifications/settings-page.tsx";
import {
  NotificationRulesFailed,
  NotificationRulesLoading,
  NotificationRulesPage,
  loadNotificationRules,
} from "./pages/notification-rules.tsx";
import { getEmailStatus } from "./email-admin.ts";
import { EmailFailed, EmailLoading, EmailPage } from "./pages/email.tsx";
import { Home, NotFound } from "./pages/home.tsx";
import {
  MembersFailed,
  MembersLoading,
  MembersPage,
} from "./pages/members.tsx";
import {
  ModulesFailed,
  ModulesLoading,
  ModulesPage,
} from "./pages/modules.tsx";
import {
  ProfileFailed,
  ProfileLoading,
  ProfilePage,
} from "./pages/profile.tsx";
import {
  AccessHistoryFailed,
  AccessHistoryLoading,
  AccessHistorySettings,
} from "./pages/access-history.tsx";
import { Failed, Loading } from "./pages/states.tsx";
import {
  WorkspaceFailed,
  WorkspaceLoading,
  WorkspacePage,
} from "./pages/workspace.tsx";
import {
  WorkspacesFailed,
  WorkspacesLoading,
  WorkspacesPage,
} from "./pages/workspaces.tsx";
import { RolesFailed, RolesLoading, RolesPage } from "./pages/roles.tsx";
import { TeamFailed, TeamLoading, TeamPage } from "./pages/team.tsx";
import { TeamsFailed, TeamsLoading, TeamsPage } from "./pages/teams.tsx";
import {
  WorkflowFailed,
  WorkflowLoading,
  WorkflowPage,
  WorkflowNewPage,
} from "./pages/workflow.tsx";
import {
  WorkflowsFailed,
  WorkflowsLoading,
  WorkflowsPage,
} from "./pages/workflows.tsx";
import {
  asAccessHistory,
  getTeam,
  listTeams,
  teamHistory,
  teamNames,
} from "./team-admin.ts";
import {
  OrganizationFailed,
  OrganizationLoading,
  OrganizationPage,
  readOrganizationSettings,
} from "./pages/organization.tsx";
import { NoWorkspace } from "./pages/no-workspace.tsx";
import { WorkspaceArea } from "./shell/workspace-switcher.tsx";
import {
  openWorkspaces,
  pathInWorkspace,
  workspacePath,
} from "./workspace-choice.ts";
import { listRoles } from "./role-admin.ts";
import { ProfileSaver, createSaveProfile } from "./profile-saver.ts";
import { Shell } from "./shell/shell.tsx";
import type { Updates } from "./updates.ts";
import {
  loadTypeSettings,
  loadWorkflowList,
  loadWorkflowPage,
} from "./workflow-admin.ts";
import {
  type AccessFilter,
  accessHistory,
  listWorkspaceMembers,
  listWorkspaces,
  noOneLeaves,
  onlyOneOpen,
  workspaceHistory,
} from "./workspace-admin.ts";

/** A workspace's number in an address: digits only. */
function workspaceNumber(value: string): number {
  if (!/^\d{1,10}$/.test(value)) throw notFound();
  return Number(value);
}

/** The filters of the access history, from the address. */
function parseAccessSearch(search: Record<string, unknown>): AccessFilter {
  const { workspace, role } = search;
  const number =
    typeof workspace === "number"
      ? workspace
      : typeof workspace === "string" && /^\d{1,10}$/.test(workspace)
        ? Number(workspace)
        : undefined;
  return {
    ...(number !== undefined && Number.isInteger(number) && number >= 0
      ? { workspace: number }
      : {}),
    ...(typeof role === "string" && role.length <= 36 ? { role } : {}),
  };
}

/**
 * A workspace the caller may not act on is not found, whatever the reason:
 * the server gives one answer for all of them.
 */
function absentWhenRefused(error: unknown): never {
  if (
    error instanceof ApiError &&
    (error.status === 400 || error.status === 403 || error.status === 404)
  ) {
    throw notFound();
  }
  throw error;
}

interface AppContext {
  /** The organization's name. Absent where there is no session. */
  orgName?: string;
  navigation: NavigationItem[];
  role: Role;
  /** Whether the user is the organization's primary owner. */
  primaryOwner: boolean;
  /** What the user may do: core's permissions and enabled modules'. */
  permissions: readonly string[];
  /** The item page's panels, from enabled modules. */
  itemPanels: readonly ItemPanelSlot[];
  /** The notification types the enabled modules' web manifests declare. */
  notificationKinds: NotificationKinds;
  /** The unread count. Absent where there is no session. */
  unread?: UnreadCount;
  /** Whether the server runs another build. Absent where there is no session. */
  updates?: Updates;
  /** Whether any module is turned on for the organization. */
  modulesOn: boolean;
  /** Whether the user sees the install's email status. */
  emailSettings: boolean;
  /** The workspaces the user can open, from the bootstrap response. */
  workspaces: readonly VisibleWorkspace[];
  /** The numbers of those whose members the user may manage. */
  manageMembersIn: readonly number[];
  /** Whether the user leads a team that is not archived. */
  leadsTeam: boolean;
  /**
   * Whether the organization has more than one open workspace, including
   * ones the user cannot open.
   */
  severalWorkspaces: boolean;
  /**
   * The workspace the app works in, which every request names. Absent for
   * a member in no workspace.
   */
  workspace?: VisibleWorkspace;
  /**
   * Works in another workspace from now on: the session is read again for
   * it and the app built anew. Absent where there is no session.
   */
  switchWorkspace?: (id: string) => void;
  /** Who is signed in. Absent where there is no session, as on the preview. */
  user?: SessionUser;
  /** Ends the session and leaves the app. Absent where there is no session. */
  signOut?: () => Promise<void>;
  /** The way to the API. Absent where there is no session. */
  api?: Api;
  /**
   * Loads the messages of every installed module, on or off, for a page
   * that names them all.
   */
  loadModuleNames?: () => Promise<void>;
}

function Root() {
  const context: AppContext = useRouteContext({ from: "__root__" });
  const { api } = context;
  // The shell shows the name as the profile saved it, without a reload.
  const [user, setUser] = useState(context.user);
  const save = useMemo(
    () =>
      api
        ? createSaveProfile(api, (saved) =>
            setUser((current) => current && { ...current, ...saved }),
          )
        : null,
    [api],
  );
  return (
    <ProfileSaver.Provider value={save}>
      <Shell
        navigation={context.navigation}
        role={context.role}
        items={context.permissions.includes(ITEM_PERMISSIONS.read)}
        {...(context.unread ? { unread: context.unread } : {})}
        {...(context.updates ? { updates: context.updates } : {})}
        {...(user ? { user } : {})}
        {...(context.signOut ? { onSignOut: context.signOut } : {})}
      />
    </ProfileSaver.Provider>
  );
}

/**
 * A workspace-level page (#105, section 7): the workspace's number is in
 * its address, `/w/<number>/...`. Another workspace the person can open is
 * switched to, and the page waits for the app built for it. A number that
 * is not theirs (archived, removed, mistyped) gives way to the current
 * workspace, without an error page. A member in no workspace is told so.
 */
export function enterWorkspace({
  context,
  params,
  location,
}: {
  context: Pick<AppContext, "workspace" | "workspaces" | "switchWorkspace">;
  params: { workspace: string };
  location: { pathname: string; searchStr: string; hash: string };
}): Promise<void> | undefined {
  const number = workspaceNumber(params.workspace);
  const current = context.workspace;
  if (!current || number === current.number) return undefined;
  const asked = openWorkspaces(context.workspaces).find(
    (one) => one.number === number,
  );
  if (asked && context.switchWorkspace) {
    context.switchWorkspace(asked.id);
    // The app is built anew for that workspace, at this address.
    return new Promise<void>(() => {});
  }
  const hash = location.hash ? `#${location.hash}` : "";
  throw redirect({
    href: `${pathInWorkspace(location.pathname, current.number)}${location.searchStr}${hash}`,
    replace: true,
  });
}

/** The frame of workspace-level pages; the notice when there is none. */
function WorkspaceRoute() {
  const { workspace } = useRouteContext({ from: "__root__" });
  if (!workspace) return <NoWorkspace />;
  return (
    <WorkspaceArea>
      <Outlet />
    </WorkspaceArea>
  );
}

/**
 * `/w/<number>` with nothing after it names no page: it leads to Home, in
 * the workspace the number names (switched to first, see `enterWorkspace`).
 */
export function toHome(): never {
  throw redirect({ href: "/", replace: true });
}

/**
 * A module's page at its address without a workspace, from a link or a
 * notification: the same page in the current workspace, or the notice for
 * a member in no workspace.
 */
export function intoWorkspace({
  context,
  location,
}: {
  context: Pick<AppContext, "workspace">;
  location: { href: string };
}): void {
  if (context.workspace) {
    throw redirect({
      href: workspacePath(location.href, context.workspace),
      replace: true,
    });
  }
}

/**
 * The route tree. Module routes are added at run time and left out of the
 * types: their paths are checked by `defineWebModule`, and the app's own
 * links stay checked against the app's own routes.
 */
function createRouteTree(moduleRoutes: {
  /** The enabled modules' routes, built on the workspace-level route. */
  routes: (parent: AnyRoute) => AnyRoute[];
  /** Their addresses without a workspace, built on the root. */
  outside: (root: AnyRoute) => AnyRoute[];
}) {
  const root = createRootRouteWithContext<AppContext>()({
    component: Root,
    notFoundComponent: NotFound,
  });
  // Every module page is workspace-level and hangs under this one.
  const workspaceLevel = createRoute({
    getParentRoute: () => root,
    path: "w/$workspace",
    beforeLoad: enterWorkspace,
    component: WorkspaceRoute,
  });
  const workspaceIndex = createRoute({
    getParentRoute: () => workspaceLevel,
    path: "/",
    beforeLoad: toHome,
  });
  const home = createRoute({
    getParentRoute: () => root,
    path: "/",
    // With nothing to open, the page names who can change that.
    loader: async ({ context }) => {
      const { api, navigation, primaryOwner } = context;
      if (!api || navigation.length > 0 || primaryOwner) return {};
      const name = await primaryOwnerName(api);
      return name === undefined ? {} : { primaryOwnerName: name };
    },
    component: Home,
  });
  // The organization's settings are for its owners and admins. For anyone
  // else the address is not found, like a disabled module's.
  const settings = createRoute({
    getParentRoute: () => root,
    path: "settings",
    beforeLoad: ({ context }) => {
      if (!isAdmin(context.role)) throw notFound();
      // Settings has no page of its own: its first page is the members.
      throw redirect({ to: "/settings/members", replace: true });
    },
  });
  const members = createRoute({
    getParentRoute: () => root,
    path: "settings/members",
    beforeLoad: ({ context }) => {
      if (!isAdmin(context.role)) throw notFound();
    },
    loader: async ({ context }) => {
      const { api } = context;
      if (!api) throw notFound();
      // With several open workspaces an invitation may name one and a role
      // there (#105, decision 9).
      const open = openWorkspaces(context.workspaces);
      const [members, invitations, roles] = await Promise.all([
        listMembers(api),
        listInvitations(api),
        open.length > 1 ? listRoles(api) : undefined,
      ]);
      return {
        members,
        invitations,
        places: roles
          ? {
              workspaces: open,
              roles: roles.roles.filter((role) => !role.archived),
            }
          : undefined,
      };
    },
    component: MembersPage,
    pendingComponent: MembersLoading,
    errorComponent: MembersFailed,
  });
  // The organization's time zone and default language (#105).
  const organization = createRoute({
    getParentRoute: () => root,
    path: "settings/organization",
    beforeLoad: ({ context }) => {
      if (!isAdmin(context.role)) throw notFound();
    },
    // Read afresh on every visit, as the profile is.
    gcTime: 0,
    loader: ({ context }) => {
      if (!context.api) throw notFound();
      return readOrganizationSettings(context.api);
    },
    component: OrganizationPage,
    pendingComponent: OrganizationLoading,
    errorComponent: OrganizationFailed,
  });
  // Turning modules on and off is for the primary owner alone (#176).
  const modules = createRoute({
    getParentRoute: () => root,
    path: "settings/modules",
    beforeLoad: ({ context }) => {
      if (!context.primaryOwner) throw notFound();
    },
    loader: async ({ context }) => {
      const { api } = context;
      if (!api) throw notFound();
      const [states] = await Promise.all([
        listModules(api),
        context.loadModuleNames?.(),
      ]);
      return states;
    },
    component: ModulesPage,
    pendingComponent: ModulesLoading,
    errorComponent: ModulesFailed,
  });
  // The organization's workspaces (#105), for owners and admins.
  const workspaces = createRoute({
    getParentRoute: () => root,
    path: "settings/workspaces",
    beforeLoad: ({ context }) => {
      if (!isAdmin(context.role)) throw notFound();
    },
    loader: ({ context }) => {
      if (!context.api) throw notFound();
      return listWorkspaces(context.api);
    },
    component: WorkspacesPage,
    pendingComponent: WorkspacesLoading,
    errorComponent: WorkspacesFailed,
  });
  // A workspace's members, workflow settings and history: for owners and
  // admins, and for those who hold `workspace.members.manage` there, which
  // only the server knows. For anyone else the address is not found.
  const workspace = createRoute({
    getParentRoute: () => root,
    path: "settings/workspaces/$number",
    loader: async ({ context, params }) => {
      const { api } = context;
      if (!api) throw notFound();
      const number = workspaceNumber(params.number);
      const admin = isAdmin(context.role);
      const [members, names, history, listed, teams, workflows] =
        await Promise.all([
          listWorkspaceMembers(api, number),
          // Every member, a blank name too: each can be added.
          api(accountRoutes.listMemberNames),
          workspaceHistory(api, number),
          admin ? listWorkspaces(api) : context.workspaces,
          // Every team, archived ones too: to add one, and to name them in
          // the history.
          listTeams(api, "all"),
          loadTypeSettings(api, number),
        ]).catch(absentWhenRefused);
      const workspace = listed.find((one) => one.number === number) ?? {
        id: "",
        number,
        key: null,
        name: null,
        archived: false,
      };
      return {
        workspace,
        members,
        people: new Map(
          names.members.map(({ userId, name }) => [userId, name] as const),
        ),
        teams,
        history,
        workflows,
        // The members' flags say so to everyone; owners and admins also
        // see every workspace. An archived workspace is never the only one.
        only:
          !workspace.archived &&
          (noOneLeaves(members.members, context.user?.id) ||
            (admin && onlyOneOpen(listed))),
      };
    },
    component: WorkspacePage,
    pendingComponent: WorkspaceLoading,
    errorComponent: WorkspaceFailed,
  });
  // The workspace roles and their permissions (#105, decision 4), for
  // owners and admins. Disabled modules' permissions are not shown.
  const rolesPage = createRoute({
    getParentRoute: () => root,
    path: "settings/roles",
    beforeLoad: ({ context }) => {
      if (!isAdmin(context.role)) throw notFound();
    },
    loader: async ({ context }) => {
      const { api } = context;
      if (!api) throw notFound();
      const [listed, modules, workspaces] = await Promise.all([
        listRoles(api),
        listModules(api),
        listWorkspaces(api),
        context.loadModuleNames?.(),
      ]);
      return {
        ...listed,
        workspaces,
        enabled: new Set(
          modules.filter((one) => one.enabled).map((one) => one.id),
        ),
      };
    },
    component: RolesPage,
    pendingComponent: RolesLoading,
    errorComponent: RolesFailed,
  });
  // Every access change (#105, decision 15), for owners and admins.
  const accessHistoryPage = createRoute({
    getParentRoute: () => root,
    path: "settings/access-history",
    validateSearch: parseAccessSearch,
    beforeLoad: ({ context }) => {
      if (!isAdmin(context.role)) throw notFound();
    },
    loaderDeps: ({ search }) => ({ filter: search }),
    loader: async ({ context, deps }) => {
      const { api } = context;
      if (!api) throw notFound();
      const [page, people, listed, roles, teams, types] = await Promise.all([
        accessHistory(api, deps.filter),
        loadPeople(api),
        listWorkspaces(api),
        api(workspaceRoutes.listWorkspaceRoles),
        teamNames(api),
        api(itemTypeRoutes.list),
      ]);
      return {
        page,
        filter: deps.filter,
        names: {
          people,
          workspaces: listed,
          roles: roles.roles.map(({ id, key, name }) => ({ id, key, name })),
          teams,
          types: types.entries,
          ...(context.user ? { viewerId: context.user.id } : {}),
        },
      };
    },
    component: AccessHistorySettings,
    pendingComponent: AccessHistoryLoading,
    errorComponent: AccessHistoryFailed,
  });
  // Teams (#103): every member reads all teams and their members. The
  // settings show the way to whoever has something to do there (see
  // settings-tabs.ts); anyone else has the address.
  const teamsPage = createRoute({
    getParentRoute: () => root,
    path: "settings/teams",
    validateSearch: (search: Record<string, unknown>): { archived?: true } =>
      search["archived"] === true || search["archived"] === "true"
        ? { archived: true }
        : {},
    loaderDeps: ({ search }) => ({ archived: search.archived === true }),
    loader: async ({ context, deps }) => {
      const { api } = context;
      if (!api) throw notFound();
      const filter = deps.archived
        ? ("archived" as const)
        : ("active" as const);
      const [teams, people] = await Promise.all([
        listTeams(api, filter),
        loadPeople(api),
      ]);
      return { teams, filter, people };
    },
    component: TeamsPage,
    pendingComponent: TeamsLoading,
    errorComponent: TeamsFailed,
  });
  // A team: its members, what membership gives, and its history for those
  // who may read it. A team that is not there is not found.
  const teamPage = createRoute({
    getParentRoute: () => root,
    path: "settings/teams/$teamId",
    loader: async ({ context, params }) => {
      const { api } = context;
      if (!api) throw notFound();
      const admin = isAdmin(context.role);
      const [detail, names, roles] = await Promise.all([
        getTeam(api, params.teamId),
        // Every member, a blank name too: each can be added.
        api(accountRoutes.listMemberNames),
        admin ? listRoles(api) : undefined,
      ]).catch(absentWhenRefused);
      const history = detail.canReadHistory
        ? asAccessHistory(
            detail.team.id,
            await teamHistory(api, detail.team.id),
          )
        : null;
      // The workspaces the team names, then the others the viewer opens.
      const named = detail.workspaces.flatMap(({ workspace }) =>
        workspace ? [workspace] : [],
      );
      const ids = new Set(named.map(({ id }) => id));
      return {
        detail,
        people: new Map(
          names.members.map(({ userId, name }) => [userId, name] as const),
        ),
        history,
        roles: roles
          ? roles.roles.map(({ id, key, name }) => ({ id, key, name }))
          : detail.workspaces.map(({ role }) => role),
        someRoles: !roles,
        workspaces: [
          ...named,
          ...context.workspaces.filter(({ id }) => !ids.has(id)),
        ],
      };
    },
    component: TeamPage,
    pendingComponent: TeamLoading,
    errorComponent: TeamFailed,
  });
  // Workflow definitions (#173), for those who hold `workflows.manage`.
  // For anyone else the addresses are not found.
  const managesWorkflows = ({ context }: { context: AppContext }) => {
    if (!context.permissions.includes(WORKFLOW_PERMISSIONS.manage)) {
      throw notFound();
    }
  };
  const workflowsPage = createRoute({
    getParentRoute: () => root,
    path: "settings/workflows",
    beforeLoad: managesWorkflows,
    // Read afresh on every visit: a definition's page changes it.
    gcTime: 0,
    loader: ({ context }) => {
      if (!context.api) throw notFound();
      return loadWorkflowList(context.api);
    },
    component: WorkflowsPage,
    pendingComponent: WorkflowsLoading,
    errorComponent: WorkflowsFailed,
  });
  const workflowNewPage = createRoute({
    getParentRoute: () => root,
    path: "settings/workflows/new",
    beforeLoad: managesWorkflows,
    gcTime: 0,
    loader: ({ context }) => {
      if (!context.api) throw notFound();
      return loadWorkflowPage(context.api);
    },
    component: WorkflowNewPage,
    pendingComponent: WorkflowLoading,
    errorComponent: WorkflowFailed,
  });
  const workflowPage = createRoute({
    getParentRoute: () => root,
    path: "settings/workflows/$workflowId",
    beforeLoad: managesWorkflows,
    // Read afresh on every visit: the page edits what it was given.
    gcTime: 0,
    loader: ({ context, params }) => {
      if (!context.api) throw notFound();
      return loadWorkflowPage(context.api, params.workflowId).catch(
        absentWhenRefused,
      );
    },
    component: WorkflowPage,
    pendingComponent: WorkflowLoading,
    errorComponent: WorkflowFailed,
  });
  // What the organization decides about notifications (#202), for owners and
  // admins. For anyone else the address is not found.
  const notificationRules = createRoute({
    getParentRoute: () => root,
    path: "settings/notifications",
    beforeLoad: ({ context }) => {
      if (!isAdmin(context.role)) throw notFound();
    },
    // Read afresh on every visit: the page changes it.
    gcTime: 0,
    loader: ({ context }) => {
      if (!context.api) throw notFound();
      return loadNotificationRules(context.api, context.notificationKinds);
    },
    component: NotificationRulesPage,
    pendingComponent: NotificationRulesLoading,
    errorComponent: NotificationRulesFailed,
  });
  // The install's email (#104), where the server says the user sees it.
  // For anyone else the address is not found.
  const email = createRoute({
    getParentRoute: () => root,
    path: "settings/email",
    beforeLoad: ({ context }) => {
      if (!context.emailSettings) throw notFound();
    },
    loader: ({ context }) => {
      const { api } = context;
      if (!api) throw notFound();
      return getEmailStatus(api);
    },
    component: EmailPage,
    pendingComponent: EmailLoading,
    errorComponent: EmailFailed,
  });
  // Core's items (#91). Every member reads them; a role without the
  // permission finds the addresses missing.
  const readsItems = ({ context }: { context: AppContext }) => {
    if (!context.permissions.includes(ITEM_PERMISSIONS.read)) throw notFound();
  };
  const items = createRoute({
    getParentRoute: () => root,
    path: "items",
    validateSearch: parseItemSearch,
    beforeLoad: readsItems,
    loaderDeps: ({ search }) => ({ search }),
    loader: ({ context, deps, abortController }) => {
      if (!context.api) throw notFound();
      return loadItemList(context.api, deps.search, abortController.signal);
    },
    component: ItemsPage,
    pendingComponent: ItemsLoading,
    errorComponent: ItemsFailed,
  });
  const programmes = createRoute({
    getParentRoute: () => root,
    path: "items/programmes",
    beforeLoad: readsItems,
    loader: async ({ context }) => {
      if (!context.api) throw notFound();
      return loadLists(context.api);
    },
    component: ProgrammesPage,
    pendingComponent: ProgrammesLoading,
    errorComponent: ProgrammesFailed,
  });
  const programme = createRoute({
    getParentRoute: () => root,
    path: "items/programmes/$programmeId",
    beforeLoad: readsItems,
    loader: ({ context, params }) => {
      if (!context.api) throw notFound();
      return loadProgrammePage(context.api, params.programmeId);
    },
    component: ProgrammePage,
    pendingComponent: ProgrammeLoading,
    errorComponent: ProgrammeFailed,
  });
  const trash = createRoute({
    getParentRoute: () => root,
    path: "items/trash",
    beforeLoad: readsItems,
    loader: ({ context }) => {
      if (!context.api) throw notFound();
      return context.api(itemRoutes.listTrash, { query: {} });
    },
    component: TrashPage,
    pendingComponent: TrashLoading,
    errorComponent: TrashFailed,
  });
  const item = createRoute({
    getParentRoute: () => root,
    path: "items/$itemId",
    beforeLoad: readsItems,
    loader: ({ context, params }) => {
      if (!context.api) throw notFound();
      return loadItemDetails(context.api, params.itemId);
    },
    component: ItemPage,
    pendingComponent: ItemLoading,
    errorComponent: ItemFailed,
  });
  // The signed-in user's inbox and their notification settings (#92).
  const inbox = createRoute({
    getParentRoute: () => root,
    path: "inbox",
    validateSearch: parseInboxSearch,
    loaderDeps: ({ search }): { filter: InboxFilter } => ({
      filter: search.filter ?? "all",
    }),
    loader: ({ context, deps }) => {
      if (!context.api) throw notFound();
      return loadInbox(context.api, deps.filter);
    },
    component: InboxPage,
    pendingComponent: InboxLoading,
    errorComponent: InboxFailed,
  });
  const notificationSettings = createRoute({
    getParentRoute: () => root,
    path: "account/notifications",
    // Loaded afresh on every visit: the page changes what it was given.
    gcTime: 0,
    loader: ({ context }) => {
      if (!context.api) throw notFound();
      return loadNotificationSettings(context.api, context.notificationKinds);
    },
    component: NotificationSettingsPage,
    pendingComponent: NotificationSettingsLoading,
    errorComponent: NotificationSettingsFailed,
  });
  // The signed-in person's name, language and colour scheme (#50).
  const profile = createRoute({
    getParentRoute: () => root,
    path: "account/profile",
    // Loaded afresh on every visit: a name saved on the page must not come
    // back from a kept copy of an earlier load.
    gcTime: 0,
    loader: ({ context }) => {
      if (!context.api) throw notFound();
      return context.api(profileRoutes.getProfile);
    },
    component: ProfilePage,
    pendingComponent: ProfileLoading,
    errorComponent: ProfileFailed,
  });
  return root.addChildren([
    home,
    inbox,
    notificationSettings,
    profile,
    settings,
    members,
    organization,
    modules,
    workspaces,
    workspace,
    rolesPage,
    accessHistoryPage,
    teamsPage,
    teamPage,
    workflowsPage,
    workflowNewPage,
    workflowPage,
    notificationRules,
    email,
    items,
    programmes,
    programme,
    trash,
    item,
    workspaceLevel.addChildren([
      workspaceIndex,
      ...(moduleRoutes.routes(workspaceLevel) as []),
    ]),
    ...(moduleRoutes.outside(root) as []),
  ]);
}

/**
 * The router for one user and organization. Only enabled modules get routes:
 * a disabled module's paths are not found and its lazy code is never
 * requested. Each module's routes hang under `/w/<number>/<id>`, in the
 * workspace the app works in; `/<id>` leads there.
 */
export function createAppRouter(options: {
  modules: readonly WebModule[];
  bootstrap: Pick<Bootstrap, "modules" | "permissions" | "role"> &
    Partial<
      Pick<
        Bootstrap,
        | "orgName"
        | "primaryOwner"
        | "emailSettings"
        | "workspaces"
        | "workspace"
        | "manageMembersIn"
        | "leadsTeam"
        | "severalWorkspaces"
      >
    >;
  user?: SessionUser;
  signOut?: () => Promise<void>;
  api?: Api;
  loadModuleNames?: () => Promise<void>;
  /** Works in another workspace, by id (see `AppContext`). */
  switchWorkspace?: (id: string) => void;
  history?: RouterHistory;
  updates?: Updates;
}) {
  const { modules, bootstrap, user, signOut, history } = options;
  const { api, loadModuleNames, switchWorkspace, updates } = options;
  const enabled = new Set(bootstrap.modules);
  const on = modules.filter((module) => enabled.has(module.id));
  const routeTree = createRouteTree({
    routes: (parent) =>
      on.flatMap((module) => {
        if (!module.routes) return [];
        const layout = createRoute({
          getParentRoute: () => parent,
          path: module.id,
        });
        return [layout.addChildren([...module.routes(layout)])];
      }),
    // `/<id>` and everything under it.
    outside: (root) =>
      on
        .filter((module) => module.routes)
        .flatMap((module) => [
          createRoute({
            getParentRoute: () => root,
            path: module.id,
            beforeLoad: intoWorkspace,
            component: NoWorkspace,
          }),
          createRoute({
            getParentRoute: () => root,
            path: `${module.id}/$`,
            beforeLoad: intoWorkspace,
            component: NoWorkspace,
          }),
        ]),
  });
  const workspaces = bootstrap.workspaces ?? [];
  // The workspace the bootstrap was read for, as the list names it.
  const workspace = workspaces.find(
    (one) => one.id === bootstrap.workspace?.id,
  );
  return createRouter({
    routeTree,
    // For every page that brings none of its own, a module's included: a
    // line while it waits, and the reason with a way on when it fails.
    defaultPendingComponent: Loading,
    defaultErrorComponent: Failed,
    context: {
      ...(bootstrap.orgName ? { orgName: bootstrap.orgName } : {}),
      // A module's pages are in the current workspace.
      navigation: navigationFor(modules, bootstrap).map((entry) => ({
        ...entry,
        path: workspacePath(entry.path, workspace),
      })),
      role: bootstrap.role,
      primaryOwner: bootstrap.primaryOwner ?? false,
      permissions: bootstrap.permissions,
      itemPanels: itemPanelsFor(modules, bootstrap),
      notificationKinds: notificationKindsFor(modules, bootstrap),
      ...(api
        ? {
            unread: createUnreadCount({
              load: async () => {
                const { count, build } = await api(
                  notificationRoutes.countUnread,
                );
                updates?.saw(build);
                return count;
              },
            }),
          }
        : {}),
      modulesOn: enabled.size > 0,
      emailSettings: bootstrap.emailSettings ?? false,
      workspaces,
      manageMembersIn: bootstrap.manageMembersIn ?? [],
      leadsTeam: bootstrap.leadsTeam ?? false,
      severalWorkspaces: bootstrap.severalWorkspaces ?? false,
      ...(workspace ? { workspace } : {}),
      ...(switchWorkspace ? { switchWorkspace } : {}),
      ...(user ? { user } : {}),
      ...(signOut ? { signOut } : {}),
      ...(api ? { api } : {}),
      ...(loadModuleNames ? { loadModuleNames } : {}),
      ...(updates ? { updates } : {}),
    },
    ...(history ? { history } : {}),
  });
}

export type AppRouter = ReturnType<typeof createAppRouter>;

declare module "@tanstack/react-router" {
  interface Register {
    router: AppRouter;
  }
}
