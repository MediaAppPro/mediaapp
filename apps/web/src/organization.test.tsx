// #105 step 13: the item's home workspace and moving it, Settings →
// Organization, and a workspace and role on the invitation form. The router
// loads in memory against a made-up API and React renders to a string.
import {
  type Bootstrap,
  ITEM_PERMISSIONS,
  type Item,
  type Locale,
  type OrganizationSettings,
  type SessionUser,
  type VisibleWorkspace,
  type WorkspaceRole,
  accountRoutes,
  itemRoutes,
  itemTypeRoutes,
  linkKindRoutes,
  organizationSettingsRoutes,
  programmeRoutes,
  workspaceRoutes,
  workflowRunRoutes,
} from "@mediaapp/shared";
import { Dialog } from "@mediaapp/ui";
import { createMemoryHistory } from "@tanstack/react-router";
import { renderToString } from "react-dom/server";
import { I18nextProvider } from "react-i18next";
import { type Api, ApiError } from "./api.ts";
import { App } from "./app.tsx";
import { EXPLAINED_ERRORS, errorMessage } from "./explain.ts";
import {
  ARCHIVED,
  MAIN,
  NEWS,
  SPORT,
  inWorkspace,
} from "./fixtures/workspaces.ts";
import { createI18n } from "./i18n.ts";
import { moveTargets, showsHome } from "./items/data.ts";
import { firstInvitedRole, invitationRequest } from "./member-admin.ts";
import { InvitationForm } from "./pages/members.tsx";
import {
  deviceChoice,
  matchingZones,
  timeZones,
  zoneLabel,
} from "./pages/time-zone-choice.tsx";
import { createAppRouter } from "./router.tsx";

const ORG = "0198f2c4-7b8e-7a51-9b3c-2f4d6e8a0c12";
const ME = "0198f2c4-7b8e-7a51-9b3c-2f4d6e8a0c10";
const CONTRIBUTOR = "0198f2c4-7b8e-7a51-9b3c-2f4d6e8a0e02";

const user: SessionUser = { id: ME, name: "Sara", email: "sara@example.test" };

const item = (fields: Partial<Item> = {}): Item => ({
  id: "0198f2c4-7b8e-7a51-9b3c-2f4d6e8a0e01",
  title: "Evening bulletin",
  description: null,
  typeId: null,
  programmeId: null,
  season: null,
  episode: null,
  madeFromId: null,
  madeFromKindId: null,
  createdBy: ME,
  createdAt: "2026-12-10T09:00:00.000Z",
  updatedAt: "2026-12-11T09:00:00.000Z",
  trashedAt: null,
  version: 1,
  homeWorkspace: { number: 1, key: null, name: "Evening News" },
  homeWorkspaceHidden: false,
  ...fields,
});

const role = (
  id: string,
  key: string | null,
  fields: Partial<WorkspaceRole> = {},
): WorkspaceRole => ({
  id,
  key,
  name: key === null ? "Legal" : null,
  position: 0,
  archived: false,
  permissions: [],
  holders: 0,
  teamHolders: [],
  ...fields,
});

const roles = [
  role("0198f2c4-7b8e-7a51-9b3c-2f4d6e8a0e01", "manager"),
  role(CONTRIBUTOR, "contributor"),
  role("0198f2c4-7b8e-7a51-9b3c-2f4d6e8a0e03", null, { archived: true }),
];

const settings: OrganizationSettings = {
  timeZone: "Asia/Riyadh",
  defaultLanguage: "ar",
};

/** The server, made up, with the item `shown` on the item page. */
function apiWith(shown: Item): Api {
  return (async (route: unknown) => {
    if (route === itemRoutes.getItemLineage) {
      return { item: shown, sources: [], derived: [] };
    }
    if (route === itemRoutes.listItemHistory) {
      return { entries: [], nextCursor: null };
    }
    if (route === workflowRunRoutes.getItemWorkflow) return { workflow: null };
    if (route === itemTypeRoutes.list) return { entries: [] };
    if (route === linkKindRoutes.list) return { entries: [] };
    if (route === programmeRoutes.listProgrammes) return { programmes: [] };
    if (route === accountRoutes.listMemberNames) return { members: [] };
    if (route === accountRoutes.listMembers) return { members: [] };
    if (route === accountRoutes.listInvitations) {
      return { emailing: true, invitations: [] };
    }
    if (route === workspaceRoutes.listWorkspaceRoles) {
      return { roles, permissions: [] };
    }
    if (route === organizationSettingsRoutes.getOrganizationSettings) {
      return settings;
    }
    throw new ApiError(404, "error.request.invalid");
  }) as Api;
}

async function load(
  path: string,
  bootstrap: Partial<Bootstrap> = {},
  options: { item?: Item; locale?: Locale } = {},
) {
  const full: Bootstrap = {
    orgId: ORG,
    orgName: "Northern Studio",
    role: "owner",
    primaryOwner: true,
    modules: [],
    permissions: Object.values(ITEM_PERMISSIONS),
    emailSettings: false,
    ...inWorkspace(MAIN, [MAIN, NEWS, SPORT, ARCHIVED]),
    manageMembersIn: [],
    leadsTeam: false,
    severalWorkspaces: false,
    ...bootstrap,
  };
  const i18n = await createI18n(options.locale ?? "en", []);
  const router = createAppRouter({
    modules: [],
    bootstrap: full,
    user,
    api: apiWith(options.item ?? item()),
    history: createMemoryHistory({ initialEntries: [path] }),
  });
  await router.load();
  return { router, html: renderToString(<App i18n={i18n} router={router} />) };
}

async function renderAt(...args: Parameters<typeof load>) {
  return (await load(...args)).html;
}

/** What the members page was loaded with. */
async function membersData(bootstrap: Partial<Bootstrap>) {
  const { router } = await load("/settings/members", bootstrap);
  const match = router.state.matches.find(
    (one) => one.routeId === "/settings/members",
  );
  return match?.loaderData as
    | { places?: { workspaces: VisibleWorkspace[]; roles: WorkspaceRole[] } }
    | undefined;
}

const itemPath = `/items/${item().id}`;
const MOVE = "Move to another workspace";

describe("the item's home workspace", () => {
  it("is named only while the organization has several", () => {
    const home0 = item({
      homeWorkspace: { number: 0, key: "default", name: null },
    });
    expect(showsHome(home0, [MAIN])).toBe(false);
    expect(showsHome(home0, [MAIN, NEWS])).toBe(true);
    // A member of one workspace still learns of others from the item.
    expect(showsHome(item(), [NEWS])).toBe(true);
    const hidden = item({ homeWorkspace: null, homeWorkspaceHidden: true });
    expect(showsHome(hidden, [MAIN])).toBe(true);
    // A member of workspace 0 alone learns it from the bootstrap.
    expect(showsHome(home0, [MAIN], true)).toBe(true);
    expect(showsHome(home0, [MAIN], false)).toBe(false);
  });

  it("moves only for owners and admins, into another open workspace", () => {
    const all = [MAIN, NEWS, SPORT, ARCHIVED];
    expect(moveTargets(item(), all, "owner")).toEqual([MAIN, SPORT]);
    expect(moveTargets(item(), all, "admin")).toEqual([MAIN, SPORT]);
    expect(moveTargets(item(), all, "member")).toEqual([]);
    const trashed = item({ trashedAt: "2026-12-12T09:00:00.000Z" });
    expect(moveTargets(trashed, all, "owner")).toEqual([]);
  });

  it("shows the home and the move to an owner", async () => {
    const html = await renderAt(itemPath);
    expect(html).toContain("Evening News");
    expect(html).toContain(MOVE);
  });

  it("reads Another workspace where the viewer cannot open it", async () => {
    const hidden = item({ homeWorkspace: null, homeWorkspaceHidden: true });
    const member = {
      role: "member" as const,
      ...inWorkspace(SPORT),
    };
    const html = await renderAt(itemPath, member, { item: hidden });
    expect(html).toContain("Another workspace");
    expect(html).not.toContain(MOVE);
    const arabic = await renderAt(itemPath, member, {
      item: hidden,
      locale: "ar",
    });
    expect(arabic).toContain("مساحة عمل أخرى");
  });

  it("names the home to a member of workspace 0 alone while there are several", async () => {
    const home0 = item({
      homeWorkspace: { number: 0, key: "default", name: null },
    });
    const member = { role: "member" as const, ...inWorkspace(MAIN) };
    const several = await renderAt(
      itemPath,
      { ...member, severalWorkspaces: true },
      { item: home0 },
    );
    expect(several).toContain(">Workspace<");
    expect(several).not.toContain(MOVE);
    const one = await renderAt(
      itemPath,
      { ...member, severalWorkspaces: false },
      { item: home0 },
    );
    expect(one).not.toContain(">Workspace<");
  });

  it("draws nothing about workspaces while there is one", async () => {
    const html = await renderAt(itemPath, inWorkspace(MAIN), {
      item: item({ homeWorkspace: { number: 0, key: "default", name: null } }),
    });
    expect(html).not.toContain(MOVE);
    expect(html).not.toContain(">Workspace<");
  });
});

describe("Settings → Organization", () => {
  it("shows the time zone and the default language to owners", async () => {
    const html = await renderAt("/settings/organization");
    expect(html).toContain("Asia/Riyadh");
    expect(html).toContain("Default language");
    expect(html).toContain('href="/settings/organization"');
    const arabic = await renderAt(
      "/settings/organization",
      {},
      { locale: "ar" },
    );
    expect(arabic).toContain("المنطقة الزمنية");
  });

  it("is not found for a member", async () => {
    const html = await renderAt("/settings/organization", { role: "member" });
    expect(html).not.toContain("Asia/Riyadh");
  });

  it("offers every IANA name, UTC first, and finds them by any word", () => {
    const zones = timeZones("Etc/Old", () => [
      "Europe/London",
      "America/Argentina/Buenos_Aires",
      "Asia/Riyadh",
    ]);
    expect(zones).toEqual([
      "UTC",
      "America/Argentina/Buenos_Aires",
      "Asia/Riyadh",
      "Etc/Old",
      "Europe/London",
    ]);
    // A runtime without the list offers UTC and the saved zone.
    const none = timeZones("Asia/Riyadh", () => {
      throw new Error("not supported");
    });
    expect(none).toEqual(["UTC", "Asia/Riyadh"]);
    expect(matchingZones(zones, "buenos aires")).toEqual([
      "America/Argentina/Buenos_Aires",
    ]);
    expect(matchingZones(zones, "ARGENTINA buenos_")).toEqual([
      "America/Argentina/Buenos_Aires",
    ]);
    expect(matchingZones(zones, "")).toEqual(zones);
    expect(zoneLabel("America/Argentina/Buenos_Aires")).toBe(
      "America/Argentina/Buenos Aires",
    );
  });

  it("offers the device's time zone first, only when it is listed and not chosen", async () => {
    const zones = ["UTC", "Asia/Riyadh", "Europe/London"];
    expect(deviceChoice(zones, "UTC", "Asia/Riyadh")).toBe("Asia/Riyadh");
    expect(deviceChoice(zones, "Asia/Riyadh", "Asia/Riyadh")).toBeUndefined();
    expect(deviceChoice(zones, "UTC", "Mars/Olympus_Mons")).toBeUndefined();
    expect(deviceChoice(zones, "UTC", undefined)).toBeUndefined();
    const said = async (locale: Locale) =>
      (await createI18n(locale, [])).t("app.organization.time_zone.device");
    expect(await said("en")).toBe("Use this device's time zone");
    expect(await said("ar")).toBe("استخدم المنطقة الزمنية لهذا الجهاز");
  });

  it("explains a refused time zone or language in both languages", async () => {
    for (const code of [
      "error.organization.time_zone_invalid",
      "error.organization.language_invalid",
      "error.workspace.archived",
      "error.workspace.not_found",
    ]) {
      expect(EXPLAINED_ERRORS).toContain(code);
      for (const locale of ["en", "ar"] as const) {
        const i18n = await createI18n(locale, []);
        const said = errorMessage(i18n.t, new ApiError(400, code));
        expect(said).not.toBe(i18n.t("app.error.general"));
      }
    }
  });
});

describe("a workspace on the invitation", () => {
  it("sends a workspace with its role, or neither", () => {
    const base = { email: " a@example.test ", role: "member" as const };
    expect(
      invitationRequest({ ...base, workspaceId: "", workspaceRoleId: "" }),
    ).toEqual({ email: "a@example.test", role: "member" });
    expect(
      invitationRequest({
        ...base,
        workspaceId: NEWS.id,
        workspaceRoleId: CONTRIBUTOR,
      }),
    ).toEqual({
      email: "a@example.test",
      role: "member",
      workspaceId: NEWS.id,
      workspaceRoleId: CONTRIBUTOR,
    });
    expect(firstInvitedRole(roles)).toBe(CONTRIBUTOR);
    expect(firstInvitedRole([])).toBe("");
  });

  it("is offered with several open workspaces, the open ones only", async () => {
    // The members page loads the open workspaces and roles only then.
    const several = await membersData({});
    expect(several?.places?.workspaces).toEqual([MAIN, NEWS, SPORT]);
    expect(several?.places?.roles.map((one) => one.key)).toEqual([
      "manager",
      "contributor",
    ]);
    const one = await membersData(inWorkspace(MAIN, [MAIN, ARCHIVED]));
    expect(one?.places).toBeUndefined();
    const i18n = await createI18n("en", []);
    const form = (places?: {
      workspaces: VisibleWorkspace[];
      roles: WorkspaceRole[];
    }) =>
      renderToString(
        <I18nextProvider i18n={i18n}>
          <Dialog open>
            <InvitationForm
              roles={["member", "admin"]}
              emailing
              {...(places ? { places } : {})}
              onInvite={async () => ({ id: "x" })}
              onMade={() => {}}
            />
          </Dialog>
        </I18nextProvider>,
      );
    const offered = form({ workspaces: [MAIN, NEWS], roles });
    expect(offered).toContain("Workspace (optional)");
    expect(offered).toContain("No workspace");
    expect(offered).toContain("Without a workspace they join none");
    expect(form()).not.toContain("Workspace (optional)");
  });
});
