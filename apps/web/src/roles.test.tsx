// Settings → Roles (#105, PR 11). The router loads in memory against a
// made-up API and React renders to a string; pressing and the narrow form
// are checked in a browser by the layout test.
import {
  type Bootstrap,
  type Locale,
  type SessionUser,
  type WorkspaceRole,
  moduleAdminRoutes,
  workspaceRoutes,
} from "@mediaapp/shared";
import { createMemoryHistory } from "@tanstack/react-router";
import { renderToString } from "react-dom/server";
import { type Api, ApiError } from "./api.ts";
import { App } from "./app.tsx";
import { EXPLAINED_ERRORS } from "./explain.ts";
import { createI18n } from "./i18n.ts";
import {
  archiveBlock,
  confirmsRevoke,
  permissionGroups,
} from "./role-admin.ts";
import { createAppRouter } from "./router.tsx";

const MANAGER = "0198f2c4-7b8e-7a51-9b3c-2f4d6e8a0e01";
const CONTRIBUTOR = "0198f2c4-7b8e-7a51-9b3c-2f4d6e8a0e02";
const REVIEWER = "0198f2c4-7b8e-7a51-9b3c-2f4d6e8a0e03";
const OLD = "0198f2c4-7b8e-7a51-9b3c-2f4d6e8a0e04";

const user: SessionUser = {
  id: "0198f2c4-7b8e-7a51-9b3c-2f4d6e8a0c10",
  name: "Sara",
  email: "sara@example.test",
};

const role = (
  id: string,
  fields: Partial<WorkspaceRole> = {},
): WorkspaceRole => ({
  id,
  key: null,
  name: null,
  position: 0,
  archived: false,
  permissions: [],
  holders: 0,
  teamHolders: [],
  ...fields,
});

const roles: WorkspaceRole[] = [
  role(MANAGER, {
    key: "manager",
    permissions: ["studio.task.read", "workspace.members.manage"],
    holders: 2,
  }),
  role(CONTRIBUTOR, {
    key: "contributor",
    permissions: ["studio.task.read"],
    holders: 0,
  }),
  role(REVIEWER, { key: "reviewer", holders: 0 }),
  role(OLD, { name: "Old desk", archived: true }),
];

const permissions = [
  { key: "studio.task.read", moduleId: "studio" },
  { key: "billing.invoice.approve", moduleId: "billing" },
  { key: "workspace.members.manage", moduleId: "core" },
];

const workspaces = [
  {
    id: "0198f2c4-7b8e-7a51-9b3c-2f4d6e8a0f01",
    number: 1,
    key: null,
    name: "Studio",
    archived: false,
  },
];

function fakeApi(listed: WorkspaceRole[]) {
  return (async (route: unknown) => {
    if (route === workspaceRoutes.listWorkspaceRoles) {
      return { roles: listed, permissions };
    }
    if (route === workspaceRoutes.listWorkspaces) {
      return { workspaces };
    }
    if (route === moduleAdminRoutes.listModules) {
      return {
        modules: [
          {
            id: "studio",
            enabled: true,
            parked: { expire: 0, resume: 0, hold: 0 },
          },
          {
            id: "billing",
            enabled: false,
            parked: { expire: 0, resume: 0, hold: 0 },
          },
        ],
      };
    }
    throw new ApiError(404, "error.request.invalid");
  }) as Api;
}

/** The reviewer role, held by an archived team and by one elsewhere. */
const heldByTeams = roles.map((one) =>
  one.id === REVIEWER
    ? {
        ...one,
        teamHolders: [
          {
            teamId: MANAGER,
            team: "Night desk",
            teamArchived: true,
            workspaceId: "0198f2c4-7b8e-7a51-9b3c-2f4d6e8a0f01",
            workspaceNumber: 1,
            workspaceArchived: false,
          },
          {
            teamId: CONTRIBUTOR,
            team: "Promo desk",
            teamArchived: false,
            workspaceId: "0198f2c4-7b8e-7a51-9b3c-2f4d6e8a0f04",
            workspaceNumber: 4,
            workspaceArchived: true,
          },
        ],
      }
    : one,
);

async function renderAt(
  role: Bootstrap["role"],
  locale: Locale = "en",
  listed: WorkspaceRole[] = roles,
) {
  const i18n = await createI18n(locale, []);
  const router = createAppRouter({
    modules: [],
    bootstrap: { role, modules: [], permissions: [], workspaces: [] },
    user,
    api: fakeApi(listed),
    history: createMemoryHistory({ initialEntries: ["/settings/roles"] }),
  });
  await router.load();
  return renderToString(<App i18n={i18n} router={router} />);
}

/** The opening tag of the button whose text ends with `text`, in `html`. */
const buttonLabelled = (html: string, label: string) =>
  html.match(new RegExp(`<button[^>]*aria-label="${label}"[^>]*>`))?.[0] ?? "";

describe("the roles page", () => {
  it("is not found for a member", async () => {
    const html = await renderAt("member");
    expect(html).not.toContain("Roles</h1>");
  });

  it("lists the roles with their holders, and why some cannot be archived", async () => {
    const html = await renderAt("admin");
    expect(html).toContain("2 people hold this role");
    expect(html).toContain("No one holds this role");
    expect(html).toContain(
      "Every new member gets this role, so it cannot be archived.",
    );
    expect(html).toContain("People hold this role, so it cannot be archived.");
    expect(buttonLabelled(html, "Archive Manager")).toContain('disabled=""');
    expect(buttonLabelled(html, "Archive Contributor")).toContain(
      'disabled=""',
    );
    expect(buttonLabelled(html, "Archive Reviewer")).not.toContain(
      'disabled=""',
    );
    expect(buttonLabelled(html, "Restore Old desk")).not.toBe("");
  });

  it("shows the grid with core first, open roles as columns, disabled modules left out", async () => {
    const html = await renderAt("owner");
    const grid = html.slice(html.indexOf('aria-label="Permissions"'));
    expect(grid.indexOf("General")).toBeLessThan(grid.indexOf("studio"));
    expect(grid).not.toContain("billing");
    // The archived role has no column.
    expect(grid).not.toContain("Old desk");
    const manages = grid.match(
      /<span[^>]*aria-label="Add and remove the workspace&#x27;s members, change their roles, set which item types use a workflow, and choose who does a step or make exceptions in a workflow: Manager"[^>]*>/,
    )?.[0];
    expect(manages).toContain('aria-checked="true"');
    const reviewerReads = grid.match(
      /<span[^>]*aria-label="studio.task.read: Reviewer"[^>]*>/,
    )?.[0];
    expect(reviewerReads).toContain('aria-checked="false"');
  });

  it("names the teams that keep a role from being archived, and where", async () => {
    const html = await renderAt("admin", "en", heldByTeams);
    // Names are isolated from the sentence around them.
    const text = html.replace(/[\u2068\u2069]/g, "");
    expect(text).toContain(
      "Teams hold this role in their workspaces, so it cannot be archived.",
    );
    expect(text).toContain(
      "Held by: Night desk (archived) in Studio and Promo desk in Workspace 4 (archived workspace)",
    );
    expect(buttonLabelled(html, "Archive Reviewer")).toContain('disabled=""');
  });

  it("speaks Arabic", async () => {
    const html = await renderAt("owner", "ar");
    expect(html).toContain("الأدوار");
    expect(html).toContain("شخصان يحملان هذا الدور");
    expect(html).toContain("عام");
  });
});

describe("the roles page's rules", () => {
  it("groups permissions by module, core first, without disabled modules", () => {
    expect(permissionGroups(permissions, new Set(["studio"]))).toEqual([
      { moduleId: "core", keys: ["workspace.members.manage"] },
      { moduleId: "studio", keys: ["studio.task.read"] },
    ]);
  });

  it("keeps Contributor and held roles from being archived", () => {
    expect(
      archiveBlock({
        key: "contributor",
        holders: 0,
        archived: false,
        teamHolders: [],
      }),
    ).toBe("contributor");
    expect(
      archiveBlock({ key: null, holders: 3, archived: false, teamHolders: [] }),
    ).toBe("held");
    expect(
      archiveBlock({
        key: "reviewer",
        holders: 0,
        archived: false,
        teamHolders: [],
      }),
    ).toBe(null);
    // Held only by a team: an archived one, or one with no members.
    expect(
      archiveBlock({
        key: null,
        holders: 0,
        archived: false,
        teamHolders: [
          {
            teamId: MANAGER,
            team: "Night desk",
            teamArchived: true,
            workspaceId: OLD,
            workspaceNumber: 2,
            workspaceArchived: false,
          },
        ],
      }),
    ).toBe("teams");
  });

  it("asks first only before taking a permission from people", () => {
    expect(confirmsRevoke({ holders: 2 }, false)).toBe(true);
    expect(confirmsRevoke({ holders: 0 }, false)).toBe(false);
    expect(confirmsRevoke({ holders: 2 }, true)).toBe(false);
  });

  it("explains every refusal of a role change", () => {
    for (const code of [
      "error.workspace_role.in_use",
      "error.workspace_role.required",
      "error.workspace_role.name_taken",
      "error.workspace_role.permission_unknown",
    ]) {
      expect(EXPLAINED_ERRORS).toContain(code);
    }
  });
});
