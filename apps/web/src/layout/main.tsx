// A development-only page that shows each page of the app with made-up data
// and no server: /layout.html?page=members&lng=ar&theme=dark. The layout
// test (layout.test.ts) opens it at several widths; it is also the quickest
// way to look at a page on a small screen by hand. It is not part of the
// production build, which starts from index.html.
import "../app.css";
import {
  type Bootstrap,
  ITEM_PERMISSIONS,
  type VisibleWorkspace,
  WORKFLOW_ERRORS,
  WORKFLOW_PERMISSIONS,
  WORKSPACE_PERMISSIONS,
  LOCALES,
  type NotificationRule,
  type NotificationSummaryTimes,
  type SessionUser,
  accountRoutes,
  bootstrapRoutes,
  emailRoutes,
  itemRoutes,
  itemTypeRoutes,
  linkKindRoutes,
  moduleAdminRoutes,
  notificationRoutes,
  organizationSettingsRoutes,
  profileRoutes,
  programmeRoutes,
  teamRoutes,
  workflowRoutes,
  workflowRunRoutes,
  workflowSettingRoutes,
  type WorkflowTypeSetting,
  workspaceRoutes,
} from "@mediaapp/shared";
import { createMemoryHistory } from "@tanstack/react-router";
import { Fragment, StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { type Api, ApiError } from "../api.ts";
import { App, Session } from "../app.tsx";
import billing from "../fixtures/billing/index.ts";
import notes from "../fixtures/notes/index.ts";
import { createI18n, loadModuleMessages } from "../i18n.ts";
import { directionOf } from "../locale.ts";
import type { Member, PendingInvitation } from "../member-admin.ts";
import type { ModuleState } from "../module-admin.ts";
import { applyTheme, deviceStore } from "../preferences.ts";
import { createAppRouter } from "../router.tsx";
import type { Organization, SessionState } from "../session.ts";
import { createUpdates } from "../updates.ts";
import { workflowViewKey } from "../workflow-view.ts";
import { tabStore } from "../workspace-choice.ts";
import { type WorkflowStart, layoutItemWorkflow } from "./item-workflow.ts";
import {
  history,
  item,
  items,
  kinds,
  lineage,
  programmes,
  seasonItems,
  seasonsOf,
  trashed,
  types,
} from "./items.ts";
import {
  mutes,
  notificationRules,
  notificationSettings,
  notifications,
  notificationsIn,
} from "./notifications.ts";
import { studio } from "./studio.tsx";
import {
  accessEntries,
  layoutWorkspaces,
  workspaceMembers,
  rolePermissions,
  workspaceRoles,
} from "./workspaces.ts";
import { LAYOUT_PAGES, type LayoutPage } from "./pages.ts";
import { layoutTeam, layoutTeamHistory, layoutTeams } from "./teams.ts";
import {
  NEW_WORKFLOW,
  layoutWorkflow,
  missingIn,
  problems,
  stepTypes,
  typeSettings,
  workflows,
} from "./workflows.ts";

const params = new URLSearchParams(location.search);
const page: LayoutPage =
  LAYOUT_PAGES.find((name) => name === params.get("page")) ?? "home";
const locale = LOCALES.find((name) => name === params.get("lng")) ?? "en";
document.documentElement.lang = locale;
document.documentElement.dir = directionOf(locale);
const theme = params.get("theme");
/**
 * `?strict=off` runs each effect once, as the built app does: React's strict
 * mode runs them twice in development, which would double the requests.
 */
const Mode = params.get("strict") === "off" ? Fragment : StrictMode;
if (theme === "light" || theme === "dark") {
  applyTheme(document.documentElement, theme);
}

const installed = [studio, notes, billing];

const user: SessionUser = {
  id: "0198f2c4-7b8e-7a51-9b3c-2f4d6e8a0c10",
  name: "Sara Karimzadeh-Haddad",
  email: "sara.karimzadeh-haddad@north-studio.example",
};

/** Long names and addresses, so that the narrowest screens are tried. */
let members: Member[] = [
  [
    "Hassan Abdelrahman Al-Mansouri",
    "hassan.al-mansouri@north-studio.example",
    "admin",
  ],
  ["Zainab Mostafavi", "zainab@north-studio.example", "admin"],
  ["Omar Saleh", "omar@north-studio.example", "owner"],
  ["نور الهدى حسيني", "noor@north-studio.example", "member"],
  [user.name, user.email, "owner"],
].map(([name = "", email = "", role], index) => ({
  userId: index === 4 ? user.id : `0198f2c4-7b8e-7a51-9b3c-2f4d6e8a0c2${index}`,
  name,
  email,
  role: role as Member["role"],
  primaryOwner: index === 4,
  joinedAt: "2026-12-09T12:00:00.000Z",
}));

/** One invitation in each state its email can be in, with long addresses. */
const invitations: PendingInvitation[] = (
  [
    ["abdelrahman.al-hashimi@partner-agency.example", "member", "failed"],
    ["lina@north-studio.example", "admin", "queued"],
    ["yusuf.okonkwo-bergstrom@north-studio.example", "member", "sent"],
    ["guest@freelance.example", "member", "none"],
  ] as const
).map(([email, role, delivery], index) => ({
  id: `0198f2c4-7b8e-7a51-9b3c-2f4d6e8a0c3${index}`,
  email,
  role,
  createdAt: "2026-12-14T10:00:00.000Z",
  expiresAt: "2026-12-21T10:00:00.000Z",
  delivery,
}));

/** The definition "workflow" pages show, as it was last saved. */
let workflow = layoutWorkflow(
  page === "workflow-problems" || page === "workflow-canvas-problems"
    ? "broken"
    : page === "workflow-named" || page === "workflow-canvas-named"
      ? "named"
      : page === "workflow-canvas-long"
        ? "long"
        : "complete",
);
// These open on the canvas, as for someone who chose it before.
if (page.startsWith("workflow-canvas")) {
  deviceStore()?.setItem(workflowViewKey(user.id), "canvas");
}

/** How each type uses its workflow in the workspace, as it was last saved. */
let settings: readonly WorkflowTypeSetting[] = typeSettings;

/** Where the item's workflow starts, on the pages that show one. */
const workflowStarts: Partial<Record<LayoutPage, WorkflowStart>> = {
  "item-workflow": "shoot",
  "item-workflow-assign": "approval",
  "item-workflow-approval": "mine",
  "item-workflow-rejected": "rejected",
  "item-workflow-exceptions": "mine",
  "item-workflow-give": "mine",
  "item-workflow-lift": "rejected",
  "item-workflow-failed": "failed",
  "item-workflow-named": "named",
};
const workflowStart = workflowStarts[page];
/** `?trouble=late` or `offline`: the viewer's first change fails. */
const itemWorkflow =
  workflowStart && layoutItemWorkflow(workflowStart, params.get("trouble"));

const moduleStates: ModuleState[] = [
  { id: "studio", enabled: true, parked: { expire: 0, resume: 0, hold: 3 } },
  { id: "notes", enabled: true, parked: { expire: 0, resume: 0, hold: 0 } },
  { id: "billing", enabled: false, parked: { expire: 2, resume: 5, hold: 0 } },
];

/** Whether the choice that `?save=` makes fail has been made. */
let failedOnce = false;

/** The server, made up: it answers, never answers, or refuses. */
function fakeApi(mode: "answer" | "wait" | "fail"): Api {
  return (async (route: unknown, input?: { query?: object; body?: object }) => {
    // Each request leaves a mark with its body, so a test can read them.
    const { method, url } = route as { method: string; url: string };
    performance.mark(`${method} ${url}`, { detail: input?.body });
    if (mode === "wait") return new Promise(() => {});
    if (mode === "fail") throw new ApiError(503, "error.service.unavailable");
    if (route === accountRoutes.listMembers) return { members };
    // The organization switched to at a link.
    if (route === accountRoutes.selectOrganization) return undefined;
    if (route === bootstrapRoutes.getBootstrap) {
      return { ...owner(ALL), orgId: linkedOrganization.orgId };
    }
    if (route === accountRoutes.passPrimaryOwner) {
      const { userId } = input?.body as { userId: string };
      members = members.map((one) => ({
        ...one,
        primaryOwner: one.userId === userId,
      }));
      return { userId };
    }
    if (route === accountRoutes.listInvitations) {
      return { emailing: page !== "members-no-email", invitations };
    }
    // A new invitation, with its link: also emailed where email is set up.
    if (
      route === accountRoutes.createInvitation ||
      route === accountRoutes.renewInvitation
    ) {
      const emailed =
        page !== "members-no-email" &&
        (input?.body as { by?: string } | undefined)?.by !== "link";
      return {
        id: `0198f2c4-7b8e-7a51-9b3c-2f4d6e8a0c3${emailed ? 9 : 8}`,
        link: "/invite#org=0198f2c4-7b8e-7a51-9b3c-2f4d6e8a0c12&token=made-up-token-for-the-layout-page",
        emailed,
      };
    }
    if (
      route === profileRoutes.getProfile ||
      route === profileRoutes.updateProfile
    ) {
      const { name, email } = user;
      return { name, email, locale: null, colorScheme: null, ...input?.body };
    }
    if (route === accountRoutes.listMemberNames) {
      return {
        members: members.map(({ userId, name, primaryOwner }) => ({
          userId,
          name,
          primaryOwner,
        })),
      };
    }
    if (route === workspaceRoutes.listWorkspaces) {
      return { workspaces: layoutWorkspaces(page === "workspaces-one") };
    }
    if (route === workspaceRoutes.listWorkspaceMembers) {
      return workspaceMembers(page === "workspace-manager", user.id);
    }
    if (
      route === workspaceRoutes.workspaceHistory ||
      route === workspaceRoutes.listAccessHistory
    ) {
      return { entries: accessEntries(user.id), nextCursor: "more" };
    }
    if (route === workspaceRoutes.listWorkspaceRoles) {
      return { roles: workspaceRoles, permissions: rolePermissions };
    }
    if (route === teamRoutes.listTeams) {
      const { archived } = (input?.query ?? {}) as { archived?: string };
      if (archived === "include") {
        return { teams: [...layoutTeams(false), ...layoutTeams(true)] };
      }
      return { teams: layoutTeams(archived === "only") };
    }
    if (route === teamRoutes.getTeam) {
      return layoutTeam(
        page === "team-lead" || page === "profile-member"
          ? "lead"
          : page === "team-member"
            ? "member"
            : "owner",
        user.id,
      );
    }
    if (route === teamRoutes.teamHistory) {
      return layoutTeamHistory(page === "team-lead");
    }
    if (
      route === organizationSettingsRoutes.getOrganizationSettings ||
      route === organizationSettingsRoutes.updateOrganizationSettings
    ) {
      return {
        timeZone: "America/Argentina/ComodRivadavia",
        defaultLanguage: "ar",
        ...input?.body,
      };
    }
    if (route === emailRoutes.getEmailStatus) {
      return { status: page === "email-invalid" ? "invalid" : "configured" };
    }
    if (route === emailRoutes.sendTestEmail) return { sent: true };
    if (route === workflowRoutes.listWorkflows) {
      return { workflows: page === "workflows-empty" ? [] : [...workflows] };
    }
    if (route === workflowRoutes.listWorkflowStepTypes) return { stepTypes };
    if (route === workflowRoutes.getWorkflow) return workflow;
    if (
      (route === workflowRoutes.createWorkflow ||
        route === workflowRoutes.saveWorkflow) &&
      !page.endsWith("-problems")
    ) {
      const missing = missingIn(
        (input?.body as Pick<typeof workflow, "steps">).steps,
      );
      if (missing.length > 0) {
        throw new ApiError(409, WORKFLOW_ERRORS.incomplete, {
          problems: missing,
        });
      }
    }
    if (route === workflowRoutes.createWorkflow) {
      workflow = {
        ...workflow,
        programmeId: null,
        ...(input?.body as Pick<typeof workflow, "steps" | "typeId">),
        id: NEW_WORKFLOW,
        version: 1,
        active: false,
      };
      return workflow;
    }
    if (route === workflowRoutes.saveWorkflow) {
      const { steps } = input?.body as Pick<typeof workflow, "steps">;
      workflow = { ...workflow, steps, version: workflow.version + 1 };
      return workflow;
    }
    if (route === workflowRoutes.setWorkflowActive) {
      if (page === "workflow-problems" || page === "workflow-canvas-problems") {
        throw new ApiError(409, WORKFLOW_ERRORS.incomplete, { problems });
      }
      if (page === "workflow-saved-by-other") {
        const steps = workflow.steps.slice(0, 2);
        workflow = { ...workflow, steps, version: workflow.version + 1 };
      }
      workflow = { ...workflow, ...(input?.body as { active: boolean }) };
      return workflow;
    }
    if (route === workflowSettingRoutes.listWorkflowSettings) {
      return { settings };
    }
    if (route === workflowSettingRoutes.setWorkflowSetting) {
      const { typeId } = (input as { params: { typeId: string } }).params;
      // Its workflow was turned off after the page was loaded.
      const refused = page === "workspace-type-refused";
      const change = refused
        ? { available: false }
        : (input?.body as Pick<WorkflowTypeSetting, "mode">);
      settings = settings.map((one) =>
        one.typeId === typeId ? { ...one, ...change } : one,
      );
      if (refused) {
        throw new ApiError(409, WORKFLOW_ERRORS.typeOff, { id: typeId });
      }
      return settings.find((one) => one.typeId === typeId);
    }
    if (route === moduleAdminRoutes.listModules) {
      return { modules: page === "modules-empty" ? [] : moduleStates };
    }
    if (route === itemRoutes.listItems) {
      const { programmeId } = (input?.query ?? {}) as { programmeId?: string };
      const listed = programmeId
        ? items.filter((one) => one.programmeId === programmeId)
        : items;
      if (page === "items-empty") return { items: [], nextCursor: null };
      return { items: listed, nextCursor: programmeId ? null : "more" };
    }
    if (route === itemRoutes.getNewItemWorkflow) {
      const { typeId, programmeId } = input?.query as {
        typeId: string;
        programmeId?: string;
      };
      const setting = settings.find((one) => one.typeId === typeId);
      // The programme has a workflow of its own for the third type.
      if (programmeId && typeId === types[2]?.id) return { mode: "required" };
      return { mode: setting?.available ? setting.mode : "free" };
    }
    if (route === itemRoutes.createItem) {
      if (page === "items-type-refused") {
        const { typeId = "" } = input?.body as { typeId?: string };
        throw new ApiError(403, WORKFLOW_ERRORS.createNotAllowed, { typeId });
      }
      return items[0];
    }
    if (route === itemRoutes.updateItem) {
      // The item has no workflow, and its programme requires one for the
      // third type.
      const { typeId } = input?.body as { typeId?: string | null };
      if (typeId && typeId === types[2]?.id) {
        throw new ApiError(409, WORKFLOW_ERRORS.newItemRequired, { typeId });
      }
      return item;
    }
    if (route === itemRoutes.getItems) {
      return { items: [...items, ...trashed], missing: [] };
    }
    if (route === itemRoutes.getItemLineage) {
      // At home in workspace 1, or in a workspace the viewer cannot open.
      if (page === "item-workspaces" || page === "item-move") {
        const homeWorkspace = { number: 1, key: null, name: workspaceOne };
        return { ...lineage, item: { ...lineage.item, homeWorkspace } };
      }
      if (page === "item-hidden") {
        return {
          ...lineage,
          item: {
            ...lineage.item,
            homeWorkspace: null,
            homeWorkspaceHidden: true,
          },
        };
      }
      return lineage;
    }
    if (route === itemRoutes.listItemHistory) {
      return { entries: history, nextCursor: null };
    }
    const ofWorkflow = itemWorkflow?.(route, input);
    if (ofWorkflow !== undefined) return ofWorkflow;
    if (route === workflowRunRoutes.getItemWorkflow) return { workflow: null };
    if (route === itemRoutes.listTrash) {
      return { items: trashed, nextCursor: "more" };
    }
    if (route === itemTypeRoutes.list) return { entries: types };
    if (route === linkKindRoutes.list) return { entries: kinds };
    if (route === programmeRoutes.listProgrammes) return { programmes };
    if (route === programmeRoutes.getProgramme) return programmes[0];
    if (route === programmeRoutes.listProgrammeSeasons) {
      return { seasons: seasonsOf(programmes[0]?.id ?? "") };
    }
    if (route === programmeRoutes.listSeasonItems) {
      const { season, cursor } = (input?.query ?? {}) as {
        season?: number;
        cursor?: string;
      };
      return {
        items: seasonItems(programmes[0]?.id ?? "", season ?? null),
        // The latest season has more than one page, to show Load more.
        nextCursor: season === 5 && !cursor ? "more" : null,
      };
    }
    if (route === programmeRoutes.getNextEpisode) {
      const { season } = (input?.query ?? {}) as { season?: number };
      const numbers = seasonItems(programmes[0]?.id ?? "", season ?? null)
        .map((one) => one.episode ?? 0)
        .concat(0);
      return { episode: Math.max(...numbers) + 1 };
    }
    if (route === notificationRoutes.listNotifications) {
      const { filter } = (input?.query ?? {}) as { filter?: string };
      const all =
        page === "inbox-workspaces" || page === "inbox-panel-workspaces"
          ? notificationsIn(layoutWorkspaces(false).slice(0, 3))
          : notifications;
      const listed =
        page === "inbox-empty"
          ? []
          : all.filter((one) => filter !== "unread" || one.readAt === null);
      return {
        notifications: listed,
        nextCursor: listed.length ? "more" : null,
      };
    }
    if (route === notificationRoutes.countUnread) {
      return { count: page === "inbox-empty" ? 0 : 128, build: "server" };
    }
    if (
      route === notificationRoutes.markRead ||
      route === notificationRoutes.markAllRead
    ) {
      return { count: 1 };
    }
    if (route === notificationRoutes.listNotificationTypes) {
      if (failedOnce && params.get("save") === "lost") {
        throw new ApiError(0, "error.network.unreachable");
      }
      return notificationSettings;
    }
    if (route === notificationRoutes.setNotificationPreference) {
      const { body } = input as { body: { enabled: boolean } };
      // `?save=lost` or `?save=fixed`: the first choice is not saved, and
      // the server cannot be read either while the connection is lost.
      const fails = params.get("save");
      if (fails && !failedOnce) {
        failedOnce = true;
        await new Promise((resolve) => setTimeout(resolve, 300));
        throw fails === "lost"
          ? new ApiError(0, "error.network.unreachable")
          : new ApiError(409, "error.notification.fixed");
      }
      return { enabled: body.enabled, fixed: false };
    }
    if (route === notificationRoutes.setEmailFrequency) {
      return (input as { body: unknown }).body;
    }
    if (route === notificationRoutes.listNotificationRules) {
      return notificationRules;
    }
    if (route === notificationRoutes.setNotificationRule) {
      if (page === "notification-rules-refused") {
        throw new ApiError(403, "error.permission.denied");
      }
      const { params, body } = input as {
        params: { type: string; channel: "inbox" | "email" };
        body: { rule: NotificationRule };
      };
      const row = notificationRules.types.find(
        ({ type }) => type === params.type,
      );
      if (row) row.rules = { ...row.rules, [params.channel]: body.rule };
      return body;
    }
    if (route === notificationRoutes.setSummaryTimes) {
      if (page === "notification-rules-refused") {
        throw new ApiError(403, "error.permission.denied");
      }
      const { body } = input as { body: Partial<NotificationSummaryTimes> };
      notificationRules.summaries = { ...notificationRules.summaries, ...body };
      return notificationRules.summaries;
    }
    if (route === notificationRoutes.listMutes) return { mutes };
    if (route === notificationRoutes.addMute) {
      return {
        groupKey: (input as { body?: { groupKey?: string } }).body?.groupKey,
        createdAt: new Date().toISOString(),
      };
    }
    if (route === notificationRoutes.removeMute) return undefined;
    throw new ApiError(404, "error.request.invalid");
  }) as Api;
}

/** A page of the app itself, after sign-in. */
interface Inside {
  path: string;
  bootstrap: Bootstrap;
  api: "answer" | "wait" | "fail";
}

/** The bootstrap's workspaces: `list`, working in `current`. */
const inWorkspace = (
  list: VisibleWorkspace[],
  current: VisibleWorkspace | undefined = list[0],
): Pick<Bootstrap, "workspaces" | "workspace"> => ({
  workspaces: list,
  workspace: current ? { id: current.id, number: current.number } : null,
});

/** The primary owner of an organization with one workspace. */
const owner = (modules: string[]): Bootstrap => ({
  orgId: "0198f2c4-7b8e-7a51-9b3c-2f4d6e8a0c12",
  orgName: "Northern Studio",
  role: "owner",
  primaryOwner: true,
  modules,
  permissions: [
    ...Object.values(ITEM_PERMISSIONS),
    ...Object.values(WORKFLOW_PERMISSIONS),
  ],
  emailSettings: true,
  ...inWorkspace(layoutWorkspaces(true)),
  manageMembersIn: [],
  leadsTeam: false,
  severalWorkspaces: false,
});

/** An owner working in workspace 1 of several, with a long name. */
const several: Bootstrap = {
  ...owner(["studio", "notes"]),
  severalWorkspaces: true,
  ...inWorkspace(layoutWorkspaces(false), layoutWorkspaces(false)[1]),
};

/** Workspace 1's name, long, as `layoutWorkspaces` gives it. */
const workspaceOne = layoutWorkspaces(false)[1]?.name ?? null;

/** A member of workspace 2 only, in an organization with several. */
const memberOfOne: Bootstrap = {
  ...owner(["studio", "notes"]),
  severalWorkspaces: true,
  role: "member",
  primaryOwner: false,
  emailSettings: false,
  permissions: [ITEM_PERMISSIONS.read, ITEM_PERMISSIONS.update],
  ...inWorkspace(layoutWorkspaces(false).filter((one) => one.number === 2)),
};

/** A member of workspace 0 only, in an organization with several. */
const memberOfMain: Bootstrap = {
  ...memberOfOne,
  ...inWorkspace(layoutWorkspaces(false).filter((one) => one.number === 0)),
};

/** A member in no workspace (#105, section 7). */
const nowhere: Bootstrap = {
  ...owner(["studio", "notes"]),
  severalWorkspaces: true,
  role: "member",
  primaryOwner: false,
  permissions: Object.values(ITEM_PERMISSIONS),
  emailSettings: false,
  ...inWorkspace([]),
};

const ALL = ["studio", "notes"];

/** A member who manages the members of workspace 2, and nothing else. */
const manager: Bootstrap = {
  ...owner(ALL),
  severalWorkspaces: true,
  role: "member",
  primaryOwner: false,
  emailSettings: false,
  permissions: [
    ...Object.values(ITEM_PERMISSIONS),
    WORKSPACE_PERMISSIONS.manageMembers,
  ],
  ...inWorkspace(layoutWorkspaces(false).filter((one) => one.number === 2)),
  manageMembersIn: [2],
};

/**
 * The same manager, also in workspaces 0 and 1, working in workspace 2,
 * who manages the members of 0 and 2.
 */
const managerOfSeveral: Bootstrap = {
  ...manager,
  ...inWorkspace(layoutWorkspaces(false), layoutWorkspaces(false)[2]),
  manageMembersIn: [0, 2],
};

const inside: Partial<Record<LayoutPage, Inside>> = {
  home: { path: "/", bootstrap: owner(ALL), api: "answer" },
  "home-empty": { path: "/", bootstrap: owner([]), api: "answer" },
  // For anyone but the primary owner, who is named.
  "home-empty-member": {
    path: "/",
    bootstrap: { ...memberOfOne, modules: [] },
    api: "answer",
  },
  "home-no-workspace": { path: "/", bootstrap: nowhere, api: "answer" },
  members: { path: "/settings/members", bootstrap: owner(ALL), api: "answer" },
  "members-no-email": {
    path: "/settings/members",
    bootstrap: owner(ALL),
    api: "answer",
  },
  // The invitation form, with a workspace and a role there chosen.
  "members-invite-workspace": {
    path: "/settings/members",
    bootstrap: several,
    api: "answer",
  },
  organization: {
    path: "/settings/organization",
    bootstrap: owner(ALL),
    api: "answer",
  },
  // The list of time zones, searched.
  "organization-time-zone": {
    path: "/settings/organization",
    bootstrap: owner(ALL),
    api: "answer",
  },
  modules: { path: "/settings/modules", bootstrap: owner(ALL), api: "answer" },
  "modules-empty": {
    path: "/settings/modules",
    bootstrap: owner(ALL),
    api: "answer",
  },
  email: { path: "/settings/email", bootstrap: owner(ALL), api: "answer" },
  "email-invalid": {
    path: "/settings/email",
    bootstrap: owner(ALL),
    api: "answer",
  },
  workspaces: {
    path: "/settings/workspaces",
    bootstrap: owner(ALL),
    api: "answer",
  },
  "workspaces-one": {
    path: "/settings/workspaces",
    bootstrap: owner(ALL),
    api: "answer",
  },
  workspace: {
    path: "/settings/workspaces/2",
    bootstrap: owner(ALL),
    api: "answer",
  },
  "workspace-manager": {
    path: "/settings/workspaces/2",
    bootstrap: manager,
    api: "answer",
  },
  // A change that is refused: the type's workflow was turned off meanwhile.
  "workspace-type-refused": {
    path: "/settings/workspaces/2",
    bootstrap: managerOfSeveral,
    api: "answer",
  },
  roles: {
    path: "/settings/roles",
    bootstrap: owner(ALL),
    api: "answer",
  },
  "access-history": {
    path: "/settings/access-history",
    bootstrap: owner(ALL),
    api: "answer",
  },
  teams: { path: "/settings/teams", bootstrap: owner(ALL), api: "answer" },
  "teams-archived": {
    path: "/settings/teams?archived=true",
    bootstrap: owner(ALL),
    api: "answer",
  },
  // A member: "New team" is off, with the reason; no settings tabs.
  "teams-member": {
    path: "/settings/teams",
    bootstrap: memberOfOne,
    api: "answer",
  },
  // A lead: Settings, with the Teams tab alone.
  "teams-lead": {
    path: "/settings/teams",
    bootstrap: { ...memberOfOne, leadsTeam: true },
    api: "answer",
  },
  team: {
    path: `/settings/teams/${layoutTeams(false)[0]?.id ?? ""}`,
    bootstrap: owner(ALL),
    api: "answer",
  },
  // A lead: changes ordinary members, not leads; a workspace is hidden.
  "team-lead": {
    path: `/settings/teams/${layoutTeams(false)[0]?.id ?? ""}`,
    bootstrap: { ...memberOfOne, leadsTeam: true },
    api: "answer",
  },
  // Any other member: reads it, every action off with its reason.
  "team-member": {
    path: `/settings/teams/${layoutTeams(false)[0]?.id ?? ""}`,
    bootstrap: memberOfOne,
    api: "answer",
  },
  // The form that adds members, with what membership gives.
  "team-add": {
    path: `/settings/teams/${layoutTeams(false)[0]?.id ?? ""}`,
    bootstrap: owner(ALL),
    api: "answer",
  },
  workflows: {
    path: "/settings/workflows",
    bootstrap: owner(ALL),
    api: "answer",
  },
  "workflows-empty": {
    path: "/settings/workflows",
    bootstrap: owner(ALL),
    api: "answer",
  },
  workflow: {
    path: `/settings/workflows/${workflow.id}`,
    bootstrap: owner(ALL),
    api: "answer",
  },
  "workflow-named": {
    path: `/settings/workflows/${workflow.id}`,
    bootstrap: owner(ALL),
    api: "answer",
  },
  "workflow-new": {
    path: "/settings/workflows/new",
    bootstrap: owner(ALL),
    api: "answer",
  },
  // Turned on, and refused for every reason there is.
  "workflow-problems": {
    path: `/settings/workflows/${workflow.id}`,
    bootstrap: owner(ALL),
    api: "answer",
  },
  // The same page on the canvas: the usual definition, one with three
  // returns, and the refused one.
  "workflow-canvas": {
    path: `/settings/workflows/${workflow.id}`,
    bootstrap: owner(ALL),
    api: "answer",
  },
  "workflow-canvas-long": {
    path: `/settings/workflows/${workflow.id}`,
    bootstrap: owner(ALL),
    api: "answer",
  },
  "workflow-canvas-named": {
    path: `/settings/workflows/${workflow.id}`,
    bootstrap: owner(ALL),
    api: "answer",
  },
  // One step chosen, with its form open.
  "workflow-canvas-step": {
    path: `/settings/workflows/${workflow.id}`,
    bootstrap: owner(ALL),
    api: "answer",
  },
  // The same, in full screen.
  "workflow-canvas-full": {
    path: `/settings/workflows/${workflow.id}`,
    bootstrap: owner(ALL),
    api: "answer",
  },
  "workflow-canvas-new": {
    path: "/settings/workflows/new",
    bootstrap: owner(ALL),
    api: "answer",
  },
  "workflow-canvas-problems": {
    path: `/settings/workflows/${workflow.id}`,
    bootstrap: owner(ALL),
    api: "answer",
  },
  // Someone else saves a shorter version before the switch is pressed.
  "workflow-saved-by-other": {
    path: `/settings/workflows/${workflow.id}`,
    bootstrap: owner(ALL),
    api: "answer",
  },
  loading: { path: "/settings/members", bootstrap: owner(ALL), api: "wait" },
  failed: { path: "/settings/members", bootstrap: owner(ALL), api: "fail" },
  "not-found": { path: "/nowhere", bootstrap: owner(ALL), api: "answer" },
  module: { path: "/w/0/studio/today", bootstrap: owner(ALL), api: "answer" },
  "module-workspaces": {
    path: "/w/1/studio/today",
    bootstrap: several,
    api: "answer",
  },
  // The switcher's menu: from the rail, or below the page's title.
  "workspace-menu": {
    path: "/w/1/studio/today",
    bootstrap: several,
    api: "answer",
  },
  "workspace-menu-manager": {
    path: "/w/2/studio/today",
    bootstrap: managerOfSeveral,
    api: "answer",
  },
  // The "More" sheet, which starts with the workspaces (below 1024px).
  "more-workspaces": { path: "/items", bootstrap: several, api: "answer" },
  "more-workspaces-manager": {
    path: "/items",
    bootstrap: managerOfSeveral,
    api: "answer",
  },
  "no-workspace": {
    path: "/studio/today",
    bootstrap: nowhere,
    api: "answer",
  },
  "items-no-workspace": { path: "/items", bootstrap: nowhere, api: "answer" },
  items: { path: "/items", bootstrap: owner(ALL), api: "answer" },
  "items-empty": { path: "/items", bootstrap: owner(ALL), api: "answer" },
  // A new item of a type whose workflow names other people to create one.
  "items-type-refused": {
    path: "/items",
    bootstrap: owner(ALL),
    api: "answer",
  },
  // With several workspaces to switch between.
  "items-workspaces": { path: "/items", bootstrap: several, api: "answer" },
  item: { path: `/items/${item.id}`, bootstrap: owner(ALL), api: "answer" },
  // With several workspaces: its home for an owner, who may move it, and
  // the dialog that moves it; "Another workspace" for a member.
  "item-workspaces": {
    path: `/items/${item.id}`,
    bootstrap: several,
    api: "answer",
  },
  "item-move": {
    path: `/items/${item.id}`,
    bootstrap: several,
    api: "answer",
  },
  "item-hidden": {
    path: `/items/${item.id}`,
    bootstrap: memberOfOne,
    api: "answer",
  },
  // At home in workspace 0, for a member of that workspace alone: the
  // bootstrap says there are others, so its home is named.
  "item-main-only": {
    path: `/items/${item.id}`,
    bootstrap: memberOfMain,
    api: "answer",
  },
  // Its workflow: a step to take; the dialogs that name who does a step, and
  // that ask why an approval returns the item; one that was rejected; a
  // manager's exceptions, in their menu and two of their dialogs; and a step
  // of the system that failed.
  "item-workflow": {
    path: `/items/${item.id}`,
    bootstrap: owner(ALL),
    api: "answer",
  },
  "item-workflow-assign": {
    path: `/items/${item.id}`,
    bootstrap: owner(ALL),
    api: "answer",
  },
  "item-workflow-approval": {
    path: `/items/${item.id}`,
    bootstrap: owner(ALL),
    api: "answer",
  },
  "item-workflow-rejected": {
    path: `/items/${item.id}`,
    bootstrap: owner(ALL),
    api: "answer",
  },
  "item-workflow-exceptions": {
    path: `/items/${item.id}`,
    bootstrap: owner(ALL),
    api: "answer",
  },
  "item-workflow-give": {
    path: `/items/${item.id}`,
    bootstrap: owner(ALL),
    api: "answer",
  },
  "item-workflow-lift": {
    path: `/items/${item.id}`,
    bootstrap: owner(ALL),
    api: "answer",
  },
  "item-workflow-named": {
    path: `/items/${item.id}`,
    bootstrap: owner(ALL),
    api: "answer",
  },
  "item-workflow-failed": {
    path: `/items/${item.id}`,
    bootstrap: owner(ALL),
    api: "answer",
  },
  programmes: {
    path: "/items/programmes",
    bootstrap: owner(ALL),
    api: "answer",
  },
  programme: {
    path: `/items/programmes/${programmes[0]?.id ?? ""}`,
    bootstrap: owner(ALL),
    api: "answer",
  },
  trash: { path: "/items/trash", bootstrap: owner(ALL), api: "answer" },
  inbox: { path: "/inbox", bootstrap: owner(ALL), api: "answer" },
  "inbox-empty": { path: "/inbox", bootstrap: owner(ALL), api: "answer" },
  // The panel opens beside the rail, from 1024px wide (see below).
  "inbox-panel": { path: "/", bootstrap: owner(ALL), api: "answer" },
  // With several workspaces: each notification's, or "Another workspace".
  "inbox-workspaces": { path: "/inbox", bootstrap: several, api: "answer" },
  "inbox-panel-workspaces": { path: "/", bootstrap: several, api: "answer" },
  // Some of them decided by the organization, so fixed.
  "notification-settings": {
    path: "/account/notifications",
    bootstrap: owner(ALL),
    api: "answer",
  },
  "notification-rules": {
    path: "/settings/notifications",
    bootstrap: owner(ALL),
    api: "answer",
  },
  // A rule the server refused, with the reason under it (see below).
  "notification-rules-refused": {
    path: "/settings/notifications",
    bootstrap: owner(ALL),
    api: "answer",
  },
  profile: { path: "/account/profile", bootstrap: owner(ALL), api: "answer" },
  // An ordinary member's, with the teams they are in.
  "profile-member": {
    path: "/account/profile",
    bootstrap: memberOfOne,
    api: "answer",
  },
  // The account menu from the rail; below 1024px, "More" has its content.
  "account-menu": { path: "/items", bootstrap: owner(ALL), api: "answer" },
  more: { path: "/items", bootstrap: owner(ALL), api: "answer" },
  // The server runs another build: the button on the rail, or in "More".
  update: { path: "/", bootstrap: owner(ALL), api: "answer" },
  "more-update": { path: "/", bootstrap: owner(ALL), api: "answer" },
};

/** The organization a link is for, with a long name. */
const linkedOrganization: Organization = {
  orgId: "0198f2c4-7b8e-7a51-9b3c-2f4d6e8a0c13",
  slug: "south",
  name: "South Documentary and Current Affairs Productions",
  role: "member",
};

/** A page before the app: the steps of the session. */
const before: Partial<Record<LayoutPage, SessionState | "failed">> = {
  "sign-in": { status: "signed-out" },
  setup: { status: "setup" },
  invitation: {
    status: "invitation",
    link: { org: "north-studio", token: "made-up" },
    invitation: {
      email: "new.colleague.with.a.long.address@north-studio.example",
      role: "member",
      organizationName: "North Studio Productions",
    },
    user: null,
  },
  "invitation-reopen": { status: "invitation-reopen" },
  organizations: {
    status: "organizations",
    user,
    organizations: [
      {
        orgId: "0198f2c4-7b8e-7a51-9b3c-2f4d6e8a0c12",
        slug: "north-studio",
        name: "North Studio Productions",
        role: "owner",
      },
      {
        orgId: "0198f2c4-7b8e-7a51-9b3c-2f4d6e8a0c13",
        slug: "south",
        name: "South",
        role: "member",
      },
    ],
  },
  "link-switch": {
    status: "link-switch",
    user,
    organization: linkedOrganization,
    current: "North Studio Productions",
  },
  "link-not-member": { status: "link-not-member", user },
  "load-failed": "failed",
};

const i18n = await createI18n(locale, installed);
const root = document.getElementById("root");
const app = inside[page];

if (root && app) {
  await loadModuleMessages(
    i18n,
    installed.map((module) => module.id),
  );
  const updates = createUpdates({
    build: page === "update" || page === "more-update" ? "loaded" : undefined,
    store: tabStore(),
    reload: () => window.location.reload(),
  });
  updates.saw("server");
  const history = createMemoryHistory({ initialEntries: [app.path] });
  const shown = createRoot(root);
  const show = async (bootstrap: Bootstrap, switched: boolean) => {
    const router = createAppRouter({
      modules: installed,
      bootstrap,
      user,
      signOut: async () => {},
      api: fakeApi(app.api),
      loadModuleNames: async () => {},
      // As the session does it: the app is built anew for the workspace.
      switchWorkspace: (id) => {
        const { workspaces } = bootstrap;
        const chosen = workspaces.find((one) => one.id === id);
        void show(
          { ...bootstrap, ...inWorkspace([...workspaces], chosen) },
          true,
        );
      },
      history,
      updates,
    });
    if (switched) await router.load();
    shown.render(
      <Mode>
        <App i18n={i18n} router={router} />
      </Mode>,
    );
  };
  void show(app.bootstrap, false);
  if (page === "inbox-panel" || page === "inbox-panel-workspaces") {
    press("[data-inbox-trigger]");
  }
  if (page === "workspace-menu" || page === "workspace-menu-manager") {
    press("[data-workspace-switcher]");
  }
  if (page === "account-menu") press("[data-account-trigger]");
  if (
    page === "more" ||
    page === "more-update" ||
    page === "more-workspaces" ||
    page === "more-workspaces-manager"
  ) {
    press("[data-more-trigger]");
  }
  if (page === "item-move") press("[data-move-item]");
  // `?open=no` leaves the dialogs of the workflow to a test.
  if (params.get("open") !== "no") {
    if (page === "item-workflow-assign") press("[data-assign]");
    if (page === "item-workflow-approval") press("[data-outcome=return]");
    if (page === "item-workflow-exceptions") press("[data-exceptions]");
    if (page === "item-workflow-give" || page === "item-workflow-lift") {
      const kind = page.slice("item-workflow-".length);
      press("[data-exceptions]", () => press(`[data-exception-kind=${kind}]`));
    }
  }
  if (page === "team-add") press("[data-add-members]");
  if (page === "workflow-problems" || page === "workflow-canvas-problems") {
    press("[data-workflow-switch]");
  }
  if (page === "workflow-canvas-step" || page === "workflow-canvas-full") {
    press(
      () =>
        document.querySelectorAll<HTMLElement>(
          "[data-canvas] [data-step-title]",
        )[1] ?? null,
      () => {
        if (page.endsWith("full")) press("[data-canvas-control=full]");
      },
    );
  }
  if (page === "workspace-type-refused") {
    // The first type, from required to optional.
    press("[data-type-setting] [data-choice=mode]", () =>
      press(
        () =>
          document.querySelectorAll<HTMLElement>(
            '[data-slot="dropdown-menu-radio-item"]',
          )[1] ?? null,
      ),
    );
  }
  if (page === "notification-rules-refused") {
    // The first type's rule for the inbox, from required to on.
    press("[data-choice=notification-rule]", () =>
      press("[data-slot=dropdown-menu-radio-item]"),
    );
  }
  if (page === "items-type-refused") {
    // The second type, whose workflow is optional, with its workflow.
    typeInto("form input", "Studio tour");
    press("[data-choice=new-type]", () =>
      press(
        () =>
          document.querySelectorAll<HTMLElement>(
            '[data-slot="dropdown-menu-radio-item"]',
          )[2] ?? null,
        () =>
          press("[data-new-type] [role=switch]", () =>
            press("form button[type=submit]:not([disabled])"),
          ),
      ),
    );
  }
  if (page === "organization-time-zone") {
    press("[data-time-zone]", () =>
      typeInto("[data-time-zone-search]", "america"),
    );
  }
  if (page === "members-invite-workspace") {
    // The form, then its workspace: the second one on offer.
    press("[data-invite]", () =>
      press("[data-choice=workspace]", () =>
        press(
          () =>
            document.querySelectorAll<HTMLElement>(
              '[data-slot="dropdown-menu-radio-item"]',
            )[2] ?? null,
        ),
      ),
    );
  }
} else if (root) {
  const state = before[page] ?? "failed";
  createRoot(root).render(
    <StrictMode>
      <Session
        i18n={i18n}
        modules={installed}
        api={fakeApi("answer")}
        {...(page === "link-switch"
          ? {
              history: createMemoryHistory({
                initialEntries: [
                  `/items/trash?org=${linkedOrganization.orgId}`,
                ],
              }),
            }
          : {})}
        initial={{
          state,
          router: null,
          ...(state === "failed"
            ? { error: new ApiError(503, "error.service.unavailable") }
            : {}),
        }}
      />
    </StrictMode>,
  );
}

/**
 * Opens a panel, a menu or a sheet as a press on its button would, once the
 * button is there: the inbox panel from the rail (below 1024px there is no
 * rail, and the page is Home), the workspace switcher, or "More" (from
 * 1024px there is no bottom bar, and the page is as it is).
 */
function press(
  selector: string | (() => HTMLElement | null),
  then?: () => void,
) {
  const attempt = (tries: number) => {
    const button =
      typeof selector === "string"
        ? document.querySelector<HTMLElement>(selector)
        : selector();
    if (button) {
      button.click();
      then?.();
    } else if (tries > 0) requestAnimationFrame(() => attempt(tries - 1));
  };
  requestAnimationFrame(() => attempt(120));
}

/** Types `text` into a field once it is there, as a person would. */
function typeInto(selector: string, text: string) {
  const attempt = (tries: number) => {
    const field = document.querySelector<HTMLInputElement>(selector);
    if (field) {
      // React follows the value through the element's own setter.
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )?.set?.call(field, text);
      field.dispatchEvent(new Event("input", { bubbles: true }));
    } else if (tries > 0) requestAnimationFrame(() => attempt(tries - 1));
  };
  requestAnimationFrame(() => attempt(120));
}
