// Teams (#103, step 5): the list, a team's page, teams and "Through team"
// on a workspace's members page, and team changes in the histories. The
// router loads in memory against a made-up API and React renders to a
// string; pressing is checked in a browser.
import {
  type AccessHistoryEntry,
  type Bootstrap,
  type Locale,
  type SessionUser,
  type TeamDetail,
  type TeamSummary,
  type VisibleWorkspace,
  type WorkspaceMember,
  type WorkspaceTeam,
  accountRoutes,
  itemTypeRoutes,
  teamRoutes,
  workflowSettingRoutes,
  workspaceRoutes,
} from "@mediaapp/shared";
import { createMemoryHistory } from "@tanstack/react-router";
import { renderToString } from "react-dom/server";
import { type Api, ApiError } from "./api.ts";
import { App } from "./app.tsx";
import { EXPLAINED_ERRORS, errorMessage } from "./explain.ts";
import { createI18n } from "./i18n.ts";
import { createAppRouter } from "./router.tsx";
import {
  addMembersBlock,
  matchingPeople,
  teamMemberOffer,
} from "./team-admin.ts";
import {
  describeChange,
  memberOffer,
  noOneLeaves,
  teamOffer,
} from "./workspace-admin.ts";

const ORG = "0198f2c4-7b8e-7a51-9b3c-2f4d6e8a0c12";
const ME = "0198f2c4-7b8e-7a51-9b3c-2f4d6e8a0c10";
const BOSS = "0198f2c4-7b8e-7a51-9b3c-2f4d6e8a0c11";
const ANA = "0198f2c4-7b8e-7a51-9b3c-2f4d6e8a0c13";
const NADIA = "0198f2c4-7b8e-7a51-9b3c-2f4d6e8a0c15";
const MANAGER = "0198f2c4-7b8e-7a51-9b3c-2f4d6e8a0e01";
const CONTRIBUTOR = "0198f2c4-7b8e-7a51-9b3c-2f4d6e8a0e02";
const REVIEWER = "0198f2c4-7b8e-7a51-9b3c-2f4d6e8a0e03";
const DESK = "0198f2c4-7b8e-7a51-9b3c-2f4d6e8a0d01";
const SPORTS = "0198f2c4-7b8e-7a51-9b3c-2f4d6e8a0d02";

const user: SessionUser = { id: ME, name: "Sara", email: "sara@example.test" };

const workspace = (number: number): VisibleWorkspace => ({
  id: `0198f2c4-7b8e-7a51-9b3c-2f4d6e8a0f0${number}`,
  number,
  key: number === 0 ? "default" : null,
  name: number === 0 ? null : `Channel ${number}`,
  archived: false,
});

const manager = { id: MANAGER, key: "manager", name: null };
const reviewer = { id: REVIEWER, key: "reviewer", name: null };
const roles = [
  manager,
  { id: CONTRIBUTOR, key: "contributor", name: null },
  reviewer,
];

const people = [
  { userId: ME, name: "Sara" },
  { userId: BOSS, name: "Bilal" },
  { userId: ANA, name: "Ana" },
  { userId: NADIA, name: "Nadia" },
];

const summary = (
  id: string,
  name: string,
  fields: Partial<TeamSummary> = {},
): TeamSummary => ({
  id,
  name,
  description: null,
  archivedAt: null,
  createdBy: BOSS,
  createdAt: "2026-12-01T10:00:00.000Z",
  updatedAt: "2026-12-01T10:00:00.000Z",
  leadIds: [],
  memberCount: 0,
  isMember: false,
  ...fields,
});

const nightDesk = summary(DESK, "Night desk", {
  leadIds: [BOSS],
  memberCount: 3,
});
const teams = [nightDesk, summary(SPORTS, "Sports", { memberCount: 1 })];

/**
 * The night desk, with Bilal as its lead: in workspace 1, which the viewer
 * opens, and in another they cannot.
 */
const desk = (flags: Partial<TeamDetail> = {}): TeamDetail => ({
  team: { ...nightDesk, description: "Evening bulletins" },
  members: [
    { userId: BOSS, isLead: true, addedAt: "2026-12-02T10:00:00.000Z" },
    { userId: ME, isLead: false, addedAt: "2026-12-03T10:00:00.000Z" },
    { userId: ANA, isLead: false, addedAt: "2026-12-04T10:00:00.000Z" },
  ],
  workspaces: [
    { workspace: workspace(1), role: reviewer },
    { workspace: null, role: manager },
  ],
  canManage: false,
  canChangeMembers: false,
  canReadHistory: false,
  ...flags,
});

const teamEntries = [
  {
    id: "0198f2c4-7b8e-7a51-9b3c-2f4d6e8a0b01",
    at: "2026-12-16T10:00:00.000Z",
    actorId: BOSS,
    change: { action: "workspace.added", workspaceId: null, roleId: MANAGER },
  },
  {
    id: "0198f2c4-7b8e-7a51-9b3c-2f4d6e8a0b02",
    at: "2026-12-15T10:00:00.000Z",
    actorId: BOSS,
    change: { action: "member.added", userId: ANA },
  },
];

const member = (
  userId: string,
  name: string,
  roleId: string | null,
  fields: Partial<WorkspaceMember> = {},
): WorkspaceMember => ({
  userId,
  name,
  roleId,
  throughTeams: [],
  organizationRole: "member",
  canChange: roleId !== null,
  canRemove: roleId !== null,
  ...fields,
});

const deskIn = (fields: Partial<WorkspaceTeam> = {}): WorkspaceTeam => ({
  teamId: DESK,
  name: "Night desk",
  archived: false,
  roleId: REVIEWER,
  memberCount: 3,
  canChange: true,
  canRemove: true,
  ...fields,
});

/** Workspace 1: Ana is there only through the night desk; Sara both ways. */
const workspaceMembers = (team: WorkspaceTeam = deskIn()) => ({
  members: [
    member(ANA, "Ana", null, {
      throughTeams: [{ teamId: DESK, name: "Night desk" }],
    }),
    member(ME, "Sara", CONTRIBUTOR, {
      canChange: false,
      throughTeams: [{ teamId: DESK, name: "Night desk" }],
    }),
  ],
  teams: [team],
  roles,
  assignableRoleIds: [CONTRIBUTOR, REVIEWER],
});

interface Server {
  team?: TeamDetail;
  workspaceTeam?: WorkspaceTeam;
}

function fakeApi(server: Server) {
  const calls: { route: unknown; input: unknown }[] = [];
  const api = (async (route: unknown, input?: unknown) => {
    calls.push({ route, input });
    if (route === teamRoutes.listTeams) {
      const archived = (input as { query?: { archived?: string } })?.query
        ?.archived;
      return {
        teams:
          archived === "only"
            ? [
                summary(SPORTS, "Old desk", {
                  archivedAt: "2026-12-10T10:00:00.000Z",
                }),
              ]
            : teams,
      };
    }
    if (route === teamRoutes.getTeam) {
      if (!server.team) throw new ApiError(404, "error.team.not_found");
      return server.team;
    }
    if (route === teamRoutes.teamHistory) {
      return { entries: teamEntries, nextCursor: null };
    }
    if (route === accountRoutes.listMemberNames) return { members: people };
    if (route === itemTypeRoutes.list) return { entries: [] };
    if (route === workflowSettingRoutes.listWorkflowSettings) {
      return { settings: [] };
    }
    if (route === workspaceRoutes.listWorkspaceMembers) {
      return workspaceMembers(server.workspaceTeam);
    }
    if (route === workspaceRoutes.workspaceHistory) {
      return { entries: [], nextCursor: null };
    }
    if (route === workspaceRoutes.listWorkspaceRoles) {
      return {
        roles: roles.map((role, position) => ({
          ...role,
          position,
          archived: false,
          permissions: [],
          holders: 0,
          teamHolders: [],
        })),
        permissions: [],
      };
    }
    throw new ApiError(404, "error.request.invalid");
  }) as Api;
  return { api, calls };
}

const bootstrap = (role: Bootstrap["role"]): Bootstrap => ({
  orgId: ORG,
  orgName: "Northern Studio",
  role,
  primaryOwner: role === "owner",
  modules: [],
  permissions: [],
  emailSettings: false,
  workspaces: [workspace(1)],
  workspace: { id: workspace(1).id, number: 1 },
  manageMembersIn: [1],
  leadsTeam: false,
  severalWorkspaces: true,
});

async function renderAt(
  path: string,
  role: Bootstrap["role"],
  server: Server = {},
  locale: Locale = "en",
) {
  const i18n = await createI18n(locale, []);
  const { api, calls } = fakeApi(server);
  const router = createAppRouter({
    modules: [],
    bootstrap: bootstrap(role),
    user,
    api,
    history: createMemoryHistory({ initialEntries: [path] }),
  });
  await router.load();
  const html = renderToString(<App i18n={i18n} router={router} />).replace(
    /[\u2068\u2069]/g,
    "",
  );
  return { html, calls };
}

/** The opening tag of the button whose text ends with `text`. */
const buttonWith = (html: string, text: string) => {
  const before = html.slice(0, html.indexOf(`${text}</button>`));
  return before.slice(before.lastIndexOf("<button")).split(">")[0] ?? "";
};

/** The opening tag of the first element with this label. */
const labelled = (html: string, label: string) =>
  html.match(new RegExp(`<[^>]*aria-label="${label}"[^>]*>`))?.[0] ?? "";

/** The text of the element whose id `tag` describes it by. */
const reasonOf = (html: string, tag: string) => {
  const id = tag.match(/aria-describedby="([^"]+)"/)?.[1];
  if (!id) return "";
  return html.match(new RegExp(`id="${id}"[^>]*>([^<]*)<`))?.[1] ?? "missing";
};

const disabled = ' disabled=""';

describe("the teams list", () => {
  it("lists every team for a member, with leads, size and No lead, and New team off", async () => {
    const { html } = await renderAt("/settings/teams", "member");
    expect(html).toContain("Night desk");
    expect(html).toContain("Bilal");
    expect(html).toContain("3 members");
    expect(html).toContain("No lead");
    const create = buttonWith(html, "New team");
    expect(create).toContain(disabled);
    expect(reasonOf(html, create)).toBe("Only owners and admins create teams.");
    // A member has no settings tabs.
    expect(html).not.toContain('href="/settings/members"');
  });

  it("lets an owner create one, from the settings", async () => {
    const { html } = await renderAt("/settings/teams", "owner");
    expect(buttonWith(html, "New team")).not.toContain(disabled);
    expect(html).toContain('href="/settings/members"');
  });

  it("shows the archived ones when asked", async () => {
    const { html, calls } = await renderAt(
      "/settings/teams?archived=true",
      "admin",
    );
    expect(html).toContain("Old desk");
    expect(html).toContain("Archived");
    expect(
      calls.find(({ route }) => route === teamRoutes.listTeams)?.input,
    ).toEqual({ query: { archived: "only" } });
  });

  it("speaks Arabic", async () => {
    const { html } = await renderAt("/settings/teams", "member", {}, "ar");
    expect(html).toContain("الفرق");
    expect(html).toContain("بلا قائد");
    expect(html).toContain("لا ينشئ الفرق إلا المالكون والمشرفون.");
  });
});

describe("a team's page", () => {
  it("shows a member its team, what membership gives, and every action off with its reason", async () => {
    const { html, calls } = await renderAt(
      `/settings/teams/${DESK}`,
      "member",
      {
        team: desk(),
      },
    );
    expect(html).toContain("Evening bulletins");
    expect(html).toContain("What membership gives");
    expect(html).toContain("Channel 1");
    // A workspace the viewer cannot open: never named, its role still is.
    expect(html).toContain("Another workspace");
    expect(html).toContain("Manager");
    const add = buttonWith(html, "Add members");
    expect(add).toContain(disabled);
    expect(reasonOf(html, add)).toBe(
      "Only owners, admins and the team&#x27;s leads change its members.",
    );
    const archive = buttonWith(html, "Archive");
    expect(archive).toContain(disabled);
    expect(reasonOf(html, archive)).toBe(
      "Only owners and admins change the team and its leads.",
    );
    expect(labelled(html, "Remove Ana")).toContain(disabled);
    expect(labelled(html, "Make Ana a lead")).toContain(disabled);
    // No history for those who may not read it, and it is not asked for.
    expect(html).not.toContain(">History<");
    expect(calls.some(({ route }) => route === teamRoutes.teamHistory)).toBe(
      false,
    );
  });

  it("lets a lead change ordinary members only, and shows them the history", async () => {
    const lead = desk({
      members: [
        { userId: ME, isLead: true, addedAt: "2026-12-02T10:00:00.000Z" },
        { userId: BOSS, isLead: true, addedAt: "2026-12-02T10:00:00.000Z" },
        { userId: ANA, isLead: false, addedAt: "2026-12-04T10:00:00.000Z" },
      ],
      canChangeMembers: true,
      canReadHistory: true,
    });
    const { html } = await renderAt(`/settings/teams/${DESK}`, "member", {
      team: lead,
    });
    expect(buttonWith(html, "Add members")).not.toContain(disabled);
    expect(labelled(html, "Remove Ana")).not.toContain(disabled);
    const other = labelled(html, "Remove Bilal");
    expect(other).toContain(disabled);
    expect(reasonOf(html, other)).toBe("Only owners and admins remove a lead.");
    expect(labelled(html, "Remove Sara")).toContain(disabled);
    expect(labelled(html, "Make Ana a lead")).toContain(disabled);
    // The history, with the hidden workspace named so.
    expect(html).toContain("History");
    expect(html).toContain("Added it to Another workspace as Manager");
    expect(html).toContain("Added Ana");
  });

  it("lets an owner do everything", async () => {
    const { html } = await renderAt(`/settings/teams/${DESK}`, "owner", {
      team: desk({
        canManage: true,
        canChangeMembers: true,
        canReadHistory: true,
      }),
    });
    expect(html).toContain("Evening bulletins");
    for (const label of [
      "Remove Ana",
      "Remove Bilal",
      "Remove Sara",
      "Make Ana a lead",
      "Take the lead from Bilal",
    ]) {
      expect(labelled(html, label)).not.toBe("");
      expect(labelled(html, label)).not.toContain(disabled);
    }
    expect(buttonWith(html, "Archive")).not.toContain(disabled);
  });

  it("is read-only while archived, with Restore for owners and admins", async () => {
    const archived = desk({
      team: { ...desk().team, archivedAt: "2026-12-10T10:00:00.000Z" },
      canManage: true,
    });
    const { html } = await renderAt(`/settings/teams/${DESK}`, "owner", {
      team: archived,
    });
    expect(html).toContain("This team is archived");
    expect(buttonWith(html, "Restore")).not.toContain(disabled);
    expect(buttonWith(html, "Add members")).toContain(disabled);
    expect(labelled(html, "Remove Ana")).toContain(disabled);
    expect(html).toContain(
      "While the team is archived it gives none of these.",
    );
  });

  it("is not found when there is no such team", async () => {
    const { html } = await renderAt(`/settings/teams/${DESK}`, "member");
    expect(html).not.toContain("Night desk");
  });
});

describe("teams on a workspace's members page", () => {
  it("says who is there through a team, and why they are not removed here", async () => {
    const { html } = await renderAt("/settings/workspaces/1", "member");
    expect(html).toContain("Through team Night desk · Reviewer");
    expect(html).toContain("Direct");
    const remove = labelled(html, "Remove Ana");
    expect(remove).toContain(disabled);
    expect(reasonOf(html, remove)).toBe(
      "Here through a team: they are removed by changing the team or its role here.",
    );
    // The team, with its role and actions.
    expect(html).toContain("Add team");
    expect(
      labelled(html, "Change the role of the team Night desk, now Reviewer"),
    ).not.toContain(disabled);
  });

  it("turns a team's actions off, with the reason, as its flags say", async () => {
    const own = await renderAt("/settings/workspaces/1", "member", {
      workspaceTeam: deskIn({ canChange: false }),
    });
    const change = labelled(
      own.html,
      "Change the role of the team Night desk, now Reviewer",
    );
    expect(change).toContain(disabled);
    expect(reasonOf(own.html, change)).toBe(
      "You are in this team, so you cannot change its role.",
    );
    expect(labelled(own.html, "Remove the team Night desk")).not.toContain(
      disabled,
    );
    const strong = await renderAt("/settings/workspaces/1", "member", {
      workspaceTeam: deskIn({ canChange: false, canRemove: false }),
    });
    expect(labelled(strong.html, "Remove the team Night desk")).toContain(
      disabled,
    );
    expect(strong.html).toContain(
      "Its role has permissions you do not hold, so you cannot change or remove it.",
    );
  });
});

describe("the rules behind the pages", () => {
  it("reads a team's flags into what is on, and why the rest is off", () => {
    const owner = desk({ canManage: true, canChangeMembers: true });
    const lead = desk({ canChangeMembers: true });
    const plain = desk();
    const ordinary = { userId: ANA, isLead: false };
    const leader = { userId: BOSS, isLead: true };
    expect(teamMemberOffer(owner, leader, ME)).toEqual({
      lead: null,
      remove: null,
    });
    expect(teamMemberOffer(owner, { userId: ME, isLead: false }, ME)).toEqual({
      lead: null,
      remove: null,
    });
    expect(teamMemberOffer(lead, ordinary, ME)).toEqual({
      lead: "manage",
      remove: null,
    });
    expect(teamMemberOffer(lead, leader, ME).remove).toBe("lead");
    expect(
      teamMemberOffer(lead, { userId: ME, isLead: false }, ME).remove,
    ).toBe("self");
    expect(teamMemberOffer(plain, ordinary, ME).remove).toBe("members");
    const archived = desk({
      team: { ...desk().team, archivedAt: "2026-12-10T10:00:00.000Z" },
      canManage: true,
    });
    expect(teamMemberOffer(archived, ordinary, ME)).toEqual({
      lead: "archived",
      remove: "archived",
    });
    expect(addMembersBlock(lead, 4)).toBeNull();
    expect(addMembersBlock(lead, 3)).toBe("everyone");
    expect(addMembersBlock(plain, 4)).toBe("members");
  });

  it("reads a workspace team's flags", () => {
    expect(teamOffer(deskIn())).toEqual({ change: null, remove: null });
    expect(teamOffer(deskIn({ canChange: false }))).toEqual({
      change: "own_team",
      remove: null,
    });
    expect(teamOffer(deskIn({ canChange: false, canRemove: false }))).toEqual({
      change: "stronger",
      remove: "stronger",
    });
    expect(teamOffer(deskIn({ archived: true, canChange: false }))).toEqual({
      change: "archived",
      remove: null,
    });
  });

  it("never offers to remove or change someone who is there through a team", () => {
    const ana = member(ANA, "Ana", null);
    expect(memberOffer(ana, ME, false)).toEqual({
      change: "through_team",
      remove: "through_team",
    });
    // Nor does that make the workspace look like the only one.
    expect(noOneLeaves([{ ...ana, userId: ME }], ME)).toBe(false);
  });

  it("finds people by any part of their name, case ignored", () => {
    expect(matchingPeople(people, "A").map(({ name }) => name)).toEqual([
      "Ana",
      "Bilal",
      "Nadia",
      "Sara",
    ]);
    expect(matchingPeople(people, " nad ").map(({ name }) => name)).toEqual([
      "Nadia",
    ]);
  });

  it("words team changes in the histories, in both languages", async () => {
    const names = {
      people: new Map(people.map(({ userId, name }) => [userId, name])),
      roles,
      workspaces: [workspace(1)],
      teams: new Map([[DESK, "Night desk"]]),
    };
    const entry = (
      subjectType: AccessHistoryEntry["subjectType"],
      change: AccessHistoryEntry["change"],
    ): AccessHistoryEntry => ({
      id: "0198f2c4-7b8e-7a51-9b3c-2f4d6e8a0a09",
      at: "2026-12-16T10:00:00.000Z",
      actorId: BOSS,
      subjectType,
      subjectId: subjectType === "team" ? DESK : workspace(1).id,
      workspaceNumber: subjectType === "team" ? null : 1,
      change,
    });
    const words = (text: string) => text.replace(/[\u2068\u2069]/g, "");
    const en = await createI18n("en", []);
    const ar = await createI18n("ar", []);
    const added = entry("workspace", {
      action: "team.added",
      teamId: DESK,
      roleId: REVIEWER,
    });
    expect(words(describeChange(en.t, added, names, false))).toBe(
      "Added the team Night desk as Reviewer",
    );
    expect(words(describeChange(ar.t, added, names, false))).toBe(
      "أضاف الفريق Night desk بدور مدقق",
    );
    expect(
      words(
        describeChange(
          en.t,
          entry("workspace", {
            action: "team.role_changed",
            teamId: DESK,
            from: REVIEWER,
            to: MANAGER,
          }),
          names,
          true,
        ),
      ),
    ).toBe(
      "Channel 1: Changed the role of the team Night desk from Reviewer to Manager",
    );
    expect(
      words(
        describeChange(
          en.t,
          entry("team", { action: "member.lead_set", userId: ANA }),
          names,
          true,
        ),
      ),
    ).toBe("Night desk: Made Ana a lead");
    expect(
      words(
        describeChange(
          en.t,
          entry("team", {
            action: "workspace.removed",
            workspaceId: workspace(1).id,
            roleId: REVIEWER,
          }),
          names,
          false,
        ),
      ),
    ).toBe("Removed it from Channel 1");
    // A lead reads no list of roles: one they do not know is "a role".
    expect(
      words(
        describeChange(
          en.t,
          entry("team", {
            action: "workspace.added",
            workspaceId: null,
            roleId: "0198f2c4-7b8e-7a51-9b3c-2f4d6e8a0e09",
          }),
          { ...names, someRoles: true },
          false,
        ),
      ),
    ).toBe("Added it to Another workspace as a role");
  });

  it("explains every team refusal in both languages", async () => {
    for (const locale of ["en", "ar"] as const) {
      const { t } = await createI18n(locale, []);
      const general = t("app.error.general");
      for (const code of [
        "error.team.archived",
        "error.team.name_taken",
        "error.team.not_found",
        "error.team.too_many_members",
        "error.team.member_exists",
        "error.team.member_not_found",
        "error.team.workspace_exists",
        "error.team.workspace_not_found",
      ]) {
        expect(EXPLAINED_ERRORS).toContain(code);
        expect(errorMessage(t, new ApiError(409, code))).not.toBe(general);
      }
      expect(
        errorMessage(
          t,
          new ApiError(409, "error.team.too_many_members", { maximum: 500 }),
        ),
      ).toContain("500");
    }
  });
});
