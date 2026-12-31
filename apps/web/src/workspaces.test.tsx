// Settings → Workspaces, a workspace's members and history, and Settings →
// Access history (#105, PR 10). The router loads in memory against a
// made-up API and React renders to a string; pressing is checked in a
// browser.
import {
  type AccessHistoryEntry,
  type Bootstrap,
  type ItemListEntry,
  type Locale,
  type SessionUser,
  type TeamSummary,
  type VisibleWorkspace,
  type WorkspaceMember,
  type WorkspaceTeam,
  WORKFLOW_PERMISSIONS,
  type WorkflowTypeSetting,
  accountRoutes,
  itemTypeRoutes,
  teamRoutes,
  workflowSettingRoutes,
  workspaceRoutes,
} from "@mediaapp/shared";
import { Dialog } from "@mediaapp/ui";
import { createMemoryHistory } from "@tanstack/react-router";
import { renderToString } from "react-dom/server";
import { I18nextProvider } from "react-i18next";
import { type Api, ApiError } from "./api.ts";
import { App } from "./app.tsx";
import { EXPLAINED_ERRORS, errorMessage } from "./explain.ts";
import { createI18n } from "./i18n.ts";
import { types } from "./layout/items.ts";
import { typeSettings } from "./layout/workflows.ts";
import { ArchiveDescription } from "./pages/workspaces.tsx";
import { createAppRouter } from "./router.tsx";
import { modeOffers, withoutEffect } from "./workflow-admin.ts";
import {
  afterTeamRemoved,
  archivable,
  defaultRole,
  describeChange,
  leftOpenAlone,
  memberOffer,
  noOneLeaves,
  onlyOneOpen,
  roleOffers,
  shownRole,
} from "./workspace-admin.ts";

const ORG = "0198f2c4-7b8e-7a51-9b3c-2f4d6e8a0c12";
const ME = "0198f2c4-7b8e-7a51-9b3c-2f4d6e8a0c10";
const BOSS = "0198f2c4-7b8e-7a51-9b3c-2f4d6e8a0c11";
const ANA = "0198f2c4-7b8e-7a51-9b3c-2f4d6e8a0c13";
const OWNER = "0198f2c4-7b8e-7a51-9b3c-2f4d6e8a0c14";
const NEWCOMER = "0198f2c4-7b8e-7a51-9b3c-2f4d6e8a0c15";
const MANAGER = "0198f2c4-7b8e-7a51-9b3c-2f4d6e8a0e01";
const CONTRIBUTOR = "0198f2c4-7b8e-7a51-9b3c-2f4d6e8a0e02";
const REVIEWER = "0198f2c4-7b8e-7a51-9b3c-2f4d6e8a0e03";

const user: SessionUser = { id: ME, name: "Sara", email: "sara@example.test" };

const workspace = (
  number: number,
  fields: Partial<VisibleWorkspace> = {},
): VisibleWorkspace => ({
  id: `0198f2c4-7b8e-7a51-9b3c-2f4d6e8a0f0${number}`,
  number,
  key: number === 0 ? "default" : null,
  name: number === 0 ? null : `Channel ${number}`,
  archived: false,
  ...fields,
});

const roles = [
  { id: MANAGER, key: "manager", name: null },
  { id: CONTRIBUTOR, key: "contributor", name: null },
  { id: REVIEWER, key: "reviewer", name: null },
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
  canChange: true,
  canRemove: true,
  ...fields,
});

/**
 * The members of workspace 1 as a reviewer who holds
 * `workspace.members.manage` sees them: not their own role, not the
 * manager's; the contributor's and the reviewer's roles are theirs to give.
 */
const asReviewer = {
  members: [
    member(ME, "Sara", REVIEWER, { canChange: false, canRemove: true }),
    member(BOSS, "Bilal", MANAGER, { canChange: false, canRemove: false }),
    member(ANA, "Ana", CONTRIBUTOR),
    member(OWNER, "Olga", CONTRIBUTOR, {
      organizationRole: "owner",
      canChange: false,
      canRemove: false,
    }),
  ],
  teams: [] as WorkspaceTeam[],
  roles,
  assignableRoleIds: [CONTRIBUTOR, REVIEWER],
};

/** The same list as an owner or admin sees it: everything allowed. */
const asAdmin = {
  members: asReviewer.members.map((one) => ({
    ...one,
    canChange: true,
    canRemove: true,
  })),
  teams: [] as WorkspaceTeam[],
  roles,
  assignableRoleIds: [MANAGER, CONTRIBUTOR, REVIEWER],
};

const people = [
  { userId: ME, name: "Sara" },
  { userId: BOSS, name: "Bilal" },
  { userId: ANA, name: "Ana" },
  { userId: OWNER, name: "Olga" },
  { userId: NEWCOMER, name: "Nadia" },
];

const entries: AccessHistoryEntry[] = [
  {
    id: "0198f2c4-7b8e-7a51-9b3c-2f4d6e8a0a01",
    at: "2026-12-16T10:00:00.000Z",
    actorId: BOSS,
    subjectType: "workspace",
    subjectId: workspace(1).id,
    workspaceNumber: 1,
    change: {
      action: "member.role_changed",
      userId: ANA,
      from: REVIEWER,
      to: CONTRIBUTOR,
    },
  },
  {
    id: "0198f2c4-7b8e-7a51-9b3c-2f4d6e8a0a02",
    at: "2026-12-15T10:00:00.000Z",
    actorId: ME,
    subjectType: "workspace",
    subjectId: workspace(1).id,
    workspaceNumber: 1,
    change: { action: "member.added", userId: ANA, roleId: REVIEWER },
  },
];

interface Server {
  workspaces?: VisibleWorkspace[];
  teams?: TeamSummary[];
  members?: typeof asReviewer;
  /** How each item type uses its workflow; what `layout` shows. */
  settings?: WorkflowTypeSetting[];
  types?: ItemListEntry[];
  /** The server refuses the members and the settings with this status. */
  refuse?: number;
}

function fakeApi(server: Server) {
  const calls: { route: unknown; input: unknown }[] = [];
  const api = (async (route: unknown, input?: unknown) => {
    calls.push({ route, input });
    if (route === workspaceRoutes.listWorkspaces) {
      return { workspaces: server.workspaces ?? [workspace(0)] };
    }
    if (route === workspaceRoutes.listWorkspaceMembers) {
      if (server.refuse) {
        throw new ApiError(server.refuse, "error.workspace.not_member");
      }
      return server.members ?? asAdmin;
    }
    if (route === workspaceRoutes.workspaceHistory) {
      return { entries, nextCursor: null };
    }
    if (route === workspaceRoutes.listAccessHistory) {
      return { entries, nextCursor: "more" };
    }
    if (route === workspaceRoutes.listWorkspaceRoles) {
      return {
        roles: roles.map((role, position) => ({
          ...role,
          position,
          archived: false,
          permissions: [],
          holders: 0,
        })),
        permissions: [],
      };
    }
    if (route === accountRoutes.listMemberNames) return { members: people };
    if (route === teamRoutes.listTeams) return { teams: server.teams ?? [] };
    if (route === itemTypeRoutes.list) {
      return { entries: server.types ?? types };
    }
    if (route === workflowSettingRoutes.listWorkflowSettings) {
      if (server.refuse) {
        throw new ApiError(server.refuse, "error.workspace.not_member");
      }
      return { settings: server.settings ?? typeSettings };
    }
    throw new ApiError(404, "error.request.invalid");
  }) as Api;
  return { api, calls };
}

const bootstrap = (
  role: Bootstrap["role"],
  workspaces: VisibleWorkspace[],
): Bootstrap => ({
  orgId: ORG,
  orgName: "Northern Studio",
  role,
  primaryOwner: role === "owner",
  modules: [],
  permissions: role === "member" ? [] : [WORKFLOW_PERMISSIONS.manage],
  emailSettings: false,
  workspaces,
  workspace: workspaces[0] ? { id: workspaces[0].id, number: 1 } : null,
  manageMembersIn: [],
  leadsTeam: false,
  severalWorkspaces: false,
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
    bootstrap: bootstrap(role, server.workspaces ?? [workspace(1)]),
    user,
    api,
    history: createMemoryHistory({ initialEntries: [path] }),
  });
  await router.load();
  // Names in a sentence are isolated from it; the words are checked here.
  const html = renderToString(<App i18n={i18n} router={router} />).replace(
    /[\u2068\u2069]/g,
    "",
  );
  return { html, calls };
}

/** The opening tag of the first element whose tag and text match. */
const tagWith = (html: string, pattern: string) =>
  html.match(new RegExp(`<[^>]*${pattern}[^>]*>`))?.[0] ?? "";

/** The table row that holds `name`. */
const rowOf = (html: string, name: string) =>
  (
    html.split("<tr").find((row) => row.includes(`<bdi>${name}</bdi>`)) ?? ""
  ).split("</tr>")[0] ?? "";

/** The opening tag of the button whose text ends with `text`. */
const buttonWith = (html: string, text: string) => {
  const before = html.slice(0, html.indexOf(`${text}</button>`));
  return before.slice(before.lastIndexOf("<button")).split(">")[0] ?? "";
};

const disabled = ' disabled=""';

describe("what a workspace's members page offers", () => {
  it("turns off, with a short reason, what the server's flags refuse", async () => {
    const { html } = await renderAt("/settings/workspaces/1", "member", {
      members: asReviewer,
    });
    // One's own role: the menu is off, and the row says why; leaving stays.
    const own = rowOf(html, "Sara");
    expect(tagWith(own, 'aria-label="Change the role of Sara')).toContain(
      disabled,
    );
    expect(own).toContain("You cannot change your own role.");
    expect(tagWith(own, 'aria-label="Leave"')).not.toContain(disabled);
    // A stronger role: neither change nor remove, one line says why.
    const boss = rowOf(html, "Bilal");
    expect(tagWith(boss, 'aria-label="Change the role of Bilal')).toContain(
      disabled,
    );
    expect(tagWith(boss, 'aria-label="Remove Bilal"')).toContain(disabled);
    expect(boss).toContain(
      "Their role has permissions you do not hold, so you cannot change or remove them.",
    );
    // The reason is tied to the buttons it explains.
    const reason = boss.match(/<p id="([^"]+)"/)?.[1] ?? "none";
    expect(tagWith(boss, 'aria-label="Remove Bilal"')).toContain(
      `aria-describedby="${reason}"`,
    );
    // A role within the caller's: everything on, nothing to explain.
    const ana = rowOf(html, "Ana");
    expect(tagWith(ana, 'aria-label="Change the role of Ana')).not.toContain(
      disabled,
    );
    expect(tagWith(ana, 'aria-label="Remove Ana"')).not.toContain(disabled);
    expect(ana).not.toContain("you do not hold");
    // A member who manages but is not an owner or admin has no settings tabs.
    expect(html).not.toContain('href="/settings/members"');
  });

  it("turns Add member off, with the reason, when nothing can be added", async () => {
    const none = await renderAt("/settings/workspaces/1", "member", {
      members: { ...asReviewer, assignableRoleIds: [] },
    });
    const button = buttonWith(none.html, "Add member");
    expect(button).toContain(disabled);
    const reason = none.html.match(
      /<p id="([^"]+)"[^>]*>No role is within your own permissions here./,
    )?.[1];
    expect(reason).toBeDefined();
    expect(button).toContain(`aria-describedby="${reason}"`);
  });

  it("offers every role, those the caller may not give marked so", () => {
    const offers = roleOffers(roles, asReviewer.assignableRoleIds);
    expect(offers.map(({ role, allowed }) => [role.key, allowed])).toEqual([
      ["manager", false],
      ["contributor", true],
      ["reviewer", true],
    ]);
    expect(defaultRole(offers)).toBe(CONTRIBUTOR);
    expect(defaultRole(roleOffers(roles, [REVIEWER]))).toBe(REVIEWER);
    expect(defaultRole(roleOffers(roles, []))).toBeUndefined();
  });

  it("reads each member's flags into what is on, and why the rest is off", () => {
    const [self, boss, ana] = asReviewer.members;
    expect(self && memberOffer(self, ME, false)).toEqual({
      change: "own_role",
      remove: null,
    });
    expect(boss && memberOffer(boss, ME, false)).toEqual({
      change: "stronger",
      remove: "stronger",
    });
    expect(ana && memberOffer(ana, ME, false)).toEqual({
      change: null,
      remove: null,
    });
    // In the only workspace no one is removed, whatever the flags say.
    expect(ana && memberOffer(ana, ME, true)).toEqual({
      change: null,
      remove: "only_workspace",
    });
  });

  it("reads the session again after removing a team the caller is in, and goes home without access", () => {
    const CREW = "0198f2c4-7b8e-7a51-9b3c-2f4d6e8a0c21";
    const LEADS = "0198f2c4-7b8e-7a51-9b3c-2f4d6e8a0c22";
    const [self] = asReviewer.members;
    if (!self) throw new Error("No row for the caller.");
    const crew = { teamId: CREW, name: "Crew" };
    const leads = { teamId: LEADS, name: "Leads" };
    const as = (row: typeof self) => ({ members: [row] });
    // In the team, with a direct role too: what the team gave is gone.
    expect(
      afterTeamRemoved(
        as({ ...self, throughTeams: [crew] }),
        ME,
        CREW,
        "member",
      ),
    ).toBe("refresh");
    // Through another team as well: still in the workspace.
    expect(
      afterTeamRemoved(
        as({ ...self, roleId: null, throughTeams: [crew, leads] }),
        ME,
        CREW,
        "member",
      ),
    ).toBe("refresh");
    // Only through that team: nothing lets them in any more.
    expect(
      afterTeamRemoved(
        as({ ...self, roleId: null, throughTeams: [crew] }),
        ME,
        CREW,
        "member",
      ),
    ).toBe("leave");
    // A team they are not in, or an owner or admin: the page alone.
    expect(
      afterTeamRemoved(
        as({ ...self, throughTeams: [leads] }),
        ME,
        CREW,
        "member",
      ),
    ).toBe("reload");
    expect(
      afterTeamRemoved(
        as({ ...self, roleId: null, throughTeams: [crew] }),
        ME,
        CREW,
        "admin",
      ),
    ).toBe("reload");
  });

  it("lets an owner or admin do all of it", async () => {
    const { html } = await renderAt("/settings/workspaces/1", "admin", {
      workspaces: [workspace(0), workspace(1)],
      members: asAdmin,
    });
    for (const name of ["Bilal", "Ana"]) {
      const row = rowOf(html, name);
      expect(
        tagWith(row, `aria-label="Change the role of ${name}`),
      ).not.toContain(disabled);
      expect(tagWith(row, `aria-label="Remove ${name}"`)).not.toContain(
        disabled,
      );
    }
    expect(html).not.toContain("you do not hold");
    expect(buttonWith(html, "Add member")).toContain("<button");
    expect(buttonWith(html, "Add member")).not.toContain(disabled);
    // Reached from the settings, whose tabs it keeps.
    expect(html).toContain('href="/settings/workspaces"');
  });

  it("shows Owner or Admin instead of their workspace role", async () => {
    const { html } = await renderAt("/settings/workspaces/1", "owner", {
      workspaces: [workspace(0), workspace(1)],
    });
    const olga = rowOf(html, "Olga");
    expect(olga).toContain(">Owner<");
    expect(olga).not.toContain("Contributor");
    expect(olga).not.toContain('aria-label="Change the role of Olga');
    expect(shownRole({ organizationRole: "admin" })).toBe("admin");
    expect(shownRole({ organizationRole: "member" })).toBeNull();
    const arabic = await renderAt(
      "/settings/workspaces/1",
      "owner",
      { workspaces: [workspace(0), workspace(1)] },
      "ar",
    );
    expect(rowOf(arabic.html, "Olga")).toContain(">مالك<");
  });

  it("says in one line that no one leaves the only workspace", async () => {
    const one = await renderAt("/settings/workspaces/0", "owner", {
      workspaces: [workspace(0), workspace(1, { archived: true })],
    });
    const line =
      "Everyone belongs to the only workspace and cannot be removed from it.";
    expect(one.html).toContain(line);
    expect(one.html).toContain("Workspace 0");
    const note = one.html.match(
      new RegExp(`<p id="([^"]+)"[^>]*>${line}`),
    )?.[1];
    expect(note).toBeDefined();
    const ana = tagWith(rowOf(one.html, "Ana"), 'aria-label="Remove Ana"');
    expect(ana).toContain(disabled);
    expect(ana).toContain(`aria-describedby="${note}"`);
    // With a second open workspace, people can be removed again.
    const two = await renderAt("/settings/workspaces/1", "owner", {
      workspaces: [workspace(0), workspace(1)],
    });
    expect(two.html).not.toContain(line);
    expect(
      tagWith(rowOf(two.html, "Ana"), 'aria-label="Remove Ana"'),
    ).not.toContain(disabled);
    // An archived workspace is never the only one: its people can go.
    const archived = await renderAt("/settings/workspaces/1", "owner", {
      workspaces: [workspace(0), workspace(1, { archived: true })],
    });
    expect(archived.html).not.toContain(line);
    expect(
      tagWith(rowOf(archived.html, "Ana"), 'aria-label="Remove Ana"'),
    ).not.toContain(disabled);
    expect(onlyOneOpen([workspace(0), workspace(1)])).toBe(false);
    expect(onlyOneOpen([workspace(0)])).toBe(true);
  });

  it("turns Remove and Leave off in the only workspace, as the server's flags say", async () => {
    const line =
      "Everyone belongs to the only workspace and cannot be removed from it.";
    // A member who manages workspace 0 sees no other workspace, so only
    // the flags tell that it is the organization's only open one.
    const stays = {
      ...asReviewer,
      members: asReviewer.members.map((one) => ({ ...one, canRemove: false })),
    };
    const only = await renderAt("/settings/workspaces/0", "member", {
      workspaces: [workspace(0)],
      members: stays,
    });
    expect(only.html).toContain(line);
    const note = only.html.match(
      new RegExp(`<p id="([^"]+)"[^>]*>${line}`),
    )?.[1];
    expect(note).toBeDefined();
    const leave = tagWith(rowOf(only.html, "Sara"), 'aria-label="Leave"');
    expect(leave).toContain(disabled);
    expect(leave).toContain(`aria-describedby="${note}"`);
    const ana = tagWith(rowOf(only.html, "Ana"), 'aria-label="Remove Ana"');
    expect(ana).toContain(disabled);
    expect(ana).toContain(`aria-describedby="${note}"`);
    expect(noOneLeaves(stays.members, ME)).toBe(true);
    const arabic = await renderAt(
      "/settings/workspaces/0",
      "member",
      { workspaces: [workspace(0)], members: stays },
      "ar",
    );
    expect(arabic.html).toContain(
      "الجميع في مساحة العمل الوحيدة، ولا يمكن إزالة أحد منها.",
    );
    // The same member in their only visible workspace, while the
    // organization has another open one: leaving and removing stay on.
    const other = await renderAt("/settings/workspaces/0", "member", {
      workspaces: [workspace(0)],
      members: asReviewer,
    });
    expect(other.html).not.toContain(line);
    expect(
      tagWith(rowOf(other.html, "Sara"), 'aria-label="Leave"'),
    ).not.toContain(disabled);
    expect(
      tagWith(rowOf(other.html, "Ana"), 'aria-label="Remove Ana"'),
    ).not.toContain(disabled);
    expect(noOneLeaves(asReviewer.members, ME)).toBe(false);
  });

  it("asks the server by the workspace's number, and shows its history", async () => {
    const { html, calls } = await renderAt("/settings/workspaces/1", "owner", {
      workspaces: [workspace(0), workspace(1)],
    });
    const members = calls.find(
      ({ route }) => route === workspaceRoutes.listWorkspaceMembers,
    );
    expect(members?.input).toEqual({ params: { number: "1" } });
    expect(html).toContain("<h2");
    expect(html).toContain(
      "Changed the role of Ana from Reviewer to Contributor",
    );
    expect(html).toContain("Added Ana as Reviewer");
  });

  it("is not found where the server refuses it, or for a number that is none", async () => {
    const refused = await renderAt("/settings/workspaces/3", "member", {
      refuse: 403,
    });
    expect(refused.html).toContain("This page does not exist");
    const odd = await renderAt("/settings/workspaces/x1", "owner");
    expect(odd.html).toContain("This page does not exist");
    expect(odd.calls).toEqual([]);
  });
});

describe("the item types' workflows on a workspace's page", () => {
  const ARABIC_DIGITS = /[٠-٩۰-۹]/;
  /** The rows by type: their text, and the ids their choice names. */
  const rowsOf = (html: string) =>
    html
      .split("data-type-setting=")
      .slice(1)
      .map((row) => (row.split("</button>")[0] ?? "") + "</button>");
  const wordsOf = (row: string) =>
    `<${row}`
      .replace(/<[^>]+>/g, "|")
      .split(/\|+/)
      .filter(Boolean);
  const text = (html: string, id: string) =>
    html.match(new RegExp(`id="${id}"[^>]*>([^<]*)<`))?.[1] ?? "missing";
  const describedBy = (html: string, row: string) =>
    (row.match(/aria-describedby="([^"]+)"/)?.[1] ?? "")
      .split(" ")
      .filter(Boolean)
      .map((id) => text(html, id));

  const off = "It has no workflow that is on.";
  const noEffect = "No effect now: its workflow was turned off.";
  const note =
    "A type whose workflow is turned off, or that has none, can only be free. An owner or admin can turn one on.";

  it("lists every type with its mode, and says which can only be free and which have no effect", async () => {
    const { html, calls } = await renderAt("/settings/workspaces/1", "member");
    expect(
      calls.find(
        ({ route }) => route === workflowSettingRoutes.listWorkflowSettings,
      )?.input,
    ).toEqual({ params: { number: "1" } });
    const rows = rowsOf(html);
    expect(rows.map(wordsOf)).toEqual([
      ["Episode", "Required"],
      ["Video", "Optional"],
      ["Reel", "Free"],
      ["Podcast", noEffect, "Required"],
      ["Promo", off, "Free"],
      ["Clip", "Free"],
      ["Behind the scenes", noEffect, "Optional"],
    ]);
    // The choice is read with the reason, and with who can change it.
    expect(rows.map((row) => describedBy(html, row))).toEqual([
      [],
      [],
      [],
      [noEffect, note],
      [off, note],
      [],
      [noEffect, note],
    ]);
    expect(html).toContain('aria-label="Episode: Required"');
    // Only those who can turn one on get the way there.
    expect(html).not.toContain("Open Workflows");
    const owner = await renderAt("/settings/workspaces/1", "owner");
    expect(owner.html).toContain("Open Workflows");
  });

  it("says nothing of who turns one on while every type has one that is on", async () => {
    const { html } = await renderAt("/settings/workspaces/1", "owner", {
      settings: typeSettings.map((one) => ({ ...one, available: true })),
    });
    expect(rowsOf(html)).toHaveLength(typeSettings.length);
    expect(html).not.toContain(note);
    expect(html).not.toContain(noEffect);
  });

  it("marks an archived type, and leaves out one the list of types lacks", async () => {
    const { html } = await renderAt("/settings/workspaces/1", "owner", {
      types: types.map((one, index) =>
        index === 0 ? { ...one, archivedAt: "2026-12-10T10:00:00.000Z" } : one,
      ),
      settings: [
        ...typeSettings.slice(0, 2),
        { typeId: ANA, mode: "free", available: false },
      ],
    });
    expect(rowsOf(html).map(wordsOf)).toEqual([
      ["Episode", "Archived", "Required"],
      ["Video", "Optional"],
    ]);
  });

  it("is in Arabic too, with Latin digits", async () => {
    const { html } = await renderAt(
      "/settings/workspaces/1",
      "member",
      {},
      "ar",
    );
    expect(rowsOf(html).map(wordsOf).slice(2, 5)).toEqual([
      ["ريل", "بلا سير عمل"],
      ["بودكاست", "بلا أثر الآن: أُوقف سير عمله.", "إلزامي"],
      ["إعلان ترويجي", "لا سير عمل مشغّل له.", "بلا سير عمل"],
    ]);
    expect(html).toContain("يمكن لأحد المالكين أو المشرفين تشغيل واحد.");
    expect(html).not.toMatch(ARABIC_DIGITS);
  });

  it("is not there for a person who does not manage the workspace", async () => {
    const { html } = await renderAt("/settings/workspaces/1", "member", {
      refuse: 403,
    });
    expect(html).toContain("This page does not exist");
    expect(rowsOf(html)).toEqual([]);
    expect(html).not.toContain("Workflows");
  });

  it("offers optional and required only while the type's workflow is on", () => {
    const allowed = (available: boolean) =>
      modeOffers({ available })
        .filter((offer) => offer.allowed)
        .map(({ mode }) => mode);
    expect(allowed(true)).toEqual(["free", "optional", "required"]);
    expect(allowed(false)).toEqual(["free"]);
    expect(withoutEffect({ mode: "required", available: false })).toBe(true);
    expect(withoutEffect({ mode: "required", available: true })).toBe(false);
    expect(withoutEffect({ mode: "free", available: false })).toBe(false);
  });
});

describe("Settings → Workspaces", () => {
  const several = [
    workspace(0),
    workspace(1),
    workspace(2, { archived: true }),
  ];

  it("lists the workspaces with their numbers, and no archive action on workspace 0", async () => {
    const { html } = await renderAt("/settings/workspaces", "owner", {
      workspaces: several,
    });
    expect(html).toContain('aria-label="Workspace 0"');
    expect(html).toContain('aria-label="Workspace 2"');
    expect(html).toContain('aria-label="Rename Workspace"');
    expect(html).not.toContain('aria-label="Archive Workspace"');
    expect(html).toContain('aria-label="Archive Channel 1"');
    expect(html).toContain('aria-label="Restore Channel 2"');
    expect(html).toContain('href="/settings/workspaces/1"');
    expect(html).toContain("Create workspace");
    expect(archivable(workspace(0))).toBe(false);
    expect(archivable(workspace(1))).toBe(true);
  });

  it("still works with one workspace, and says what workspaces are for", async () => {
    const { html } = await renderAt("/settings/workspaces", "admin", {
      workspaces: [workspace(0)],
    });
    expect(html).toContain(
      "Everyone belongs to the only workspace and cannot be removed from it.",
    );
    expect(html).toContain("Workspaces divide the organization");
    expect(html).toContain("Create workspace");
    const arabic = await renderAt(
      "/settings/workspaces",
      "admin",
      { workspaces: [workspace(0)] },
      "ar",
    );
    expect(arabic.html).toContain("مساحات العمل");
    expect(arabic.html).toContain("الجميع في مساحة العمل الوحيدة");
  });

  it("says before archiving that everyone joins the one workspace left open", async () => {
    const archiving = async (workspaces: VisibleWorkspace[], locale: Locale) =>
      renderToString(
        <I18nextProvider i18n={await createI18n(locale, [])}>
          <Dialog open>
            <ArchiveDescription
              workspaces={workspaces}
              workspace={workspace(1)}
            />
          </Dialog>
        </I18nextProvider>,
      ).replace(/[\u2068\u2069]/g, "");
    // Workspace 2 is archived already: only the main one stays open.
    const last = await archiving(several, "en");
    expect(last).toContain("Its members lose its pages.");
    expect(last).toContain("This leaves one open workspace: Workspace.");
    expect(last).toContain(
      "becomes a contributor there, and stays one after the archived workspace is restored.",
    );
    const arabic = await archiving(several, "ar");
    expect(arabic).toContain("ويصبح كل عضو في المؤسسة ليس فيها بعد مساهمًا");
    expect(arabic).toContain("ويبقى كذلك بعد استعادة مساحة العمل المؤرشفة");
    // Two stay open: no one is added anywhere.
    const three = [workspace(0), workspace(1), workspace(2)];
    expect(await archiving(three, "en")).not.toContain("contributor");
    expect(leftOpenAlone(several, workspace(1))).toEqual(workspace(0));
    expect(leftOpenAlone(three, workspace(1))).toBeUndefined();
  });

  it("is not found for members", async () => {
    const { html, calls } = await renderAt("/settings/workspaces", "member");
    expect(html).toContain("This page does not exist");
    expect(calls).toEqual([]);
  });
});

describe("Settings → Access history", () => {
  it("shows owners and admins every change with what it was made to", async () => {
    const { html, calls } = await renderAt(
      "/settings/access-history?workspace=1",
      "admin",
      { workspaces: [workspace(0), workspace(1)] },
    );
    expect(html).toContain("Access history");
    expect(html).toContain(
      "Channel 1: Changed the role of Ana from Reviewer to Contributor",
    );
    expect(html).toContain("Show older changes");
    const listed = calls.find(
      ({ route }) => route === workspaceRoutes.listAccessHistory,
    );
    expect(listed?.input).toEqual({ query: { workspace: "1" } });
  });

  it("is not found for members", async () => {
    const { html, calls } = await renderAt(
      "/settings/access-history",
      "member",
    );
    expect(html).toContain("This page does not exist");
    expect(calls).toEqual([]);
  });

  it("names people, roles and workspaces in both languages", async () => {
    const names = {
      people: new Map(people.map(({ userId, name }) => [userId, name])),
      roles,
      workspaces: [workspace(0), workspace(1)],
      viewerId: ME,
    };
    const words = (sentence: string) => sentence.replace(/[\u2068\u2069]/g, "");
    const [changed, added] = entries;
    if (!changed || !added) throw new Error("no entries");
    const ar = await createI18n("ar", []);
    expect(words(describeChange(ar.t, changed, names, false))).toBe(
      "غيّر دور Ana من مدقق إلى مساهم",
    );
    const en = await createI18n("en", []);
    expect(words(describeChange(en.t, added, names, true))).toBe(
      "Channel 1: Added Ana as Reviewer",
    );
    const setting: AccessHistoryEntry = {
      ...added,
      change: {
        action: "workflow.mode_changed",
        typeId: "0198f2c4-7b8e-7a51-9b3c-2f4d6e8a0d02",
        from: "free",
        to: "required",
      },
    };
    const known = {
      ...names,
      types: [
        {
          id: "0198f2c4-7b8e-7a51-9b3c-2f4d6e8a0d02",
          key: "episode",
          name: null,
          position: 0,
          archivedAt: null,
        },
      ],
    };
    expect(words(describeChange(en.t, setting, known, false))).toBe(
      "Changed the workflow setting of Episode from Free to Required",
    );
    expect(words(describeChange(ar.t, setting, known, false))).toBe(
      "غيّر إعداد سير عمل النوع حلقة من بلا سير عمل إلى إلزامي",
    );
    expect(words(describeChange(en.t, setting, names, false))).toBe(
      "Changed the workflow setting of an item type from Free to Required",
    );
    const passed: AccessHistoryEntry = {
      ...changed,
      subjectType: "organization",
      subjectId: ORG,
      workspaceNumber: null,
      change: {
        action: "primary_owner.changed",
        from: ME,
        to: people[0]?.userId ?? "",
      },
    };
    const heir = people[0]?.name ?? "";
    expect(words(describeChange(en.t, passed, names, true))).toBe(
      `The organization: Made ${heir} the primary owner`,
    );
    expect(words(describeChange(ar.t, passed, names, false))).toBe(
      `جعل ${heir} المالك الأساسي`,
    );
    const renamed: AccessHistoryEntry = {
      ...changed,
      workspaceNumber: 0,
      change: { action: "workspace.renamed", from: null, to: "Head office" },
    };
    expect(words(describeChange(en.t, renamed, names, false))).toBe(
      "Renamed it from Workspace to Head office",
    );
    const role: AccessHistoryEntry = {
      ...changed,
      subjectType: "workspace_role",
      subjectId: MANAGER,
      workspaceNumber: null,
      change: { action: "role.renamed", from: null, to: "Lead" },
    };
    expect(
      words(
        describeChange(
          en.t,
          role,
          { ...names, roles: [{ id: MANAGER, key: "manager", name: "Lead" }] },
          true,
        ),
      ),
    ).toBe("Lead: Renamed it from Manager to Lead");
    const gone: AccessHistoryEntry = {
      ...changed,
      change: { action: "member.removed", userId: "someone-else" },
    };
    expect(words(describeChange(en.t, gone, names, false))).toBe(
      "Removed a former member",
    );
  });
});

describe("workspace refusals", () => {
  it("have their own sentence in both languages", async () => {
    for (const locale of ["en", "ar"] as const) {
      const { t } = await createI18n(locale, []);
      const general = t("app.error.general");
      for (const code of [
        "error.workspace.own_role",
        "error.workspace.role_not_allowed",
        "error.workspace.only_workspace",
        "error.workspace.main_kept",
      ]) {
        expect(EXPLAINED_ERRORS).toContain(code);
        expect(errorMessage(t, new ApiError(403, code))).not.toBe(general);
      }
    }
  });
});
