// Who is shown which settings (#151): the navigation offers a page only to
// someone who has something to do there. The four cases, on the rail, in the
// phone's "More" and on the pages; and that no owner-or-admin page is shown
// to, or opens for, anyone else.
import {
  type Bootstrap,
  type Locale,
  WORKFLOW_PERMISSIONS,
  teamRoutes,
} from "@mediaapp/shared";
import { createMemoryHistory } from "@tanstack/react-router";
import { renderToString } from "react-dom/server";
import { type Api, ApiError } from "./api.ts";
import { App } from "./app.tsx";
import { inWorkspace } from "./fixtures/workspaces.ts";
import { createI18n } from "./i18n.ts";
import { MyTeams } from "./pages/profile.tsx";
import { createAppRouter } from "./router.tsx";
import { settingsHome, settingsTabs } from "./settings-tabs.ts";
import { shellDestinations } from "./shell/bottom-bar.tsx";
import { languagesFit, personInitials } from "./shell/account-choices.ts";
import { type TeamSummary, myTeams } from "./team-admin.ts";

const id = (suffix: string) => `0198f2c4-7b8e-7a51-9b3c-2f4d6e8a${suffix}`;

const place = (number: number, name: string | null, archived = false) => ({
  id: id(`0e0${number}`),
  number,
  key: number === 0 ? "default" : null,
  name,
  archived,
});
const MAIN = place(0, null);
const NEWS = place(1, "Evening News");

const bootstrap = (fields: Partial<Bootstrap> = {}): Bootstrap => ({
  orgId: id("0c12"),
  orgName: "Northern Studio",
  role: "member",
  primaryOwner: false,
  modules: [],
  permissions: [],
  emailSettings: false,
  ...inWorkspace(MAIN, [MAIN, NEWS]),
  manageMembersIn: [],
  leadsTeam: false,
  severalWorkspaces: true,
  ...fields,
});

const ordinary = bootstrap();
const lead = bootstrap({ leadsTeam: true });
const manager = bootstrap({ manageMembersIn: [1] });
const owner = bootstrap({
  role: "owner",
  primaryOwner: true,
  emailSettings: true,
  permissions: [WORKFLOW_PERMISSIONS.manage],
  manageMembersIn: [0, 1],
});
const admin = bootstrap({
  role: "admin",
  permissions: [WORKFLOW_PERMISSIONS.manage],
  manageMembersIn: [0, 1],
});

/** The pages only an owner or admin opens. */
const ADMIN_PAGES = [
  "/settings/organization",
  "/settings/members",
  "/settings/workspaces",
  "/settings/roles",
  "/settings/workflows",
  "/settings/modules",
  "/settings/notifications",
  "/settings/access-history",
  "/settings/email",
];

const user = { id: id("0c10"), name: "Sara", email: "sara@example.test" };

async function renderAt(
  path: string,
  viewer: Bootstrap,
  locale: Locale = "en",
) {
  const calls: unknown[] = [];
  const api = (async (route: unknown) => {
    calls.push(route);
    if (route === teamRoutes.listTeams) return { teams: [] };
    throw new ApiError(404, "error.request.invalid");
  }) as Api;
  const i18n = await createI18n(locale, []);
  const router = createAppRouter({
    modules: [],
    bootstrap: viewer,
    user,
    api,
    history: createMemoryHistory({ initialEntries: [path] }),
  });
  await router.load();
  return { html: renderToString(<App i18n={i18n} router={router} />), calls };
}

/** The links into the settings a page has, the rail's included. */
const settingsLinks = (html: string) => [
  ...new Set(
    [...html.matchAll(/href="(\/settings[^"]*)"/g)].map(([, to]) => to),
  ),
];

describe("the settings a person is shown", () => {
  const tabsOf = async (viewer: Bootstrap, locale: Locale = "en") =>
    settingsTabs((await createI18n(locale, [])).t, viewer);

  it("are none for an ordinary member", async () => {
    expect(await tabsOf(ordinary)).toEqual([]);
    expect(settingsHome("member", [])).toBeNull();
    const { html } = await renderAt("/", ordinary);
    expect(html).not.toContain('aria-label="Settings"');
    expect(settingsLinks(html)).toEqual([]);
  });

  it("are Teams for a lead who is not an owner or admin", async () => {
    expect(await tabsOf(lead)).toEqual([
      { to: "/settings/teams", label: "Teams" },
    ]);
    const { html } = await renderAt("/", lead);
    expect(html).toContain('aria-label="Settings"');
    expect(settingsLinks(html)).toEqual(["/settings/teams"]);
  });

  it("are Teams and the workspace's members for who manages them", async () => {
    expect(await tabsOf(manager)).toEqual([
      { to: "/settings/teams", label: "Teams" },
      { to: "/settings/workspaces/1", label: "Evening News" },
    ]);
    // Workspace 0 without a name of its own is named in the language.
    const both = bootstrap({ manageMembersIn: [0, 1], leadsTeam: true });
    expect((await tabsOf(both, "ar")).map(({ label }) => label)).toEqual([
      "الفرق",
      "مساحة العمل",
      "Evening News",
    ]);
    const { html } = await renderAt("/settings/teams", manager);
    expect(html).toMatch(/<nav [^>]*aria-label="Settings"/);
    expect(settingsLinks(html)).toEqual([
      "/settings/teams",
      "/settings/workspaces/1",
    ]);
  });

  it("leave out a managed workspace that is archived", async () => {
    const old = bootstrap({
      ...inWorkspace(MAIN, [MAIN, place(3, "Old", true)]),
      manageMembersIn: [3],
    });
    expect(await tabsOf(old)).toEqual([]);
  });

  it("are every page for owners and admins, Modules for the primary owner only", async () => {
    const all = [...ADMIN_PAGES.slice(0, 2), "/settings/teams"].concat(
      ADMIN_PAGES.slice(2),
    );
    expect((await tabsOf(owner)).map(({ to }) => to)).toEqual(all);
    // Modules are the primary owner's alone, and the install's email is
    // the owner's, as the server says.
    const another = { ...owner, primaryOwner: false };
    expect((await tabsOf(another)).map(({ to }) => to)).toEqual(
      all.filter((to) => to !== "/settings/modules"),
    );
    expect((await tabsOf(admin)).map(({ to }) => to)).toEqual(
      all.filter(
        (to) => to !== "/settings/modules" && to !== "/settings/email",
      ),
    );
    for (const viewer of [another, admin]) {
      const { html, calls } = await renderAt("/settings/modules", viewer);
      expect(html).toContain(">Page not found<");
      expect(calls).toEqual([]);
    }
    for (const viewer of [owner, admin]) {
      const { html } = await renderAt("/", viewer);
      const rail = html.slice(0, html.indexOf("</aside>"));
      expect(settingsLinks(rail)).toEqual(["/settings/members"]);
    }
  });

  it("are the same through More on the phone", async () => {
    const { t } = await createI18n("en", []);
    const more = (viewer: Bootstrap) =>
      shellDestinations({
        t,
        items: true,
        navigation: [],
        role: viewer.role,
        settings: settingsTabs(t, viewer),
        unreadCount: null,
      }).rest.map(({ to }) => to);
    expect(more(ordinary)).toEqual(["/account/profile"]);
    expect(more(lead)).toEqual(["/account/profile", "/settings/teams"]);
    expect(more(manager)).toEqual(["/account/profile", "/settings/teams"]);
    expect(more(admin)).toEqual(["/account/profile", "/settings/members"]);
    expect(more(owner)).toEqual(["/account/profile", "/settings/members"]);
  });

  it("never show or open an owner's or admin's page for anyone else", async () => {
    for (const viewer of [ordinary, lead, manager]) {
      const shown = (await tabsOf(viewer)).map(({ to }) => to);
      expect(shown.filter((to) => ADMIN_PAGES.includes(to))).toEqual([]);
      for (const path of ["/settings", ...ADMIN_PAGES]) {
        const { html, calls } = await renderAt(path, viewer);
        expect(html).toContain(">Page not found<");
        expect(calls).toEqual([]);
      }
    }
  });

  it("leave the teams open to every member by address, without tabs", async () => {
    const { html } = await renderAt("/settings/teams", ordinary);
    expect(html).toMatch(/<h1[^>]*>Teams<\/h1>/);
    expect(html).not.toContain('<nav aria-label="Settings"');
  });
});

describe("my teams on the profile page", () => {
  const team = (
    teamId: string,
    name: string,
    fields: Partial<TeamSummary> = {},
  ): TeamSummary => ({
    id: teamId,
    name,
    description: null,
    archivedAt: null,
    createdBy: null,
    createdAt: "2026-12-01T10:00:00.000Z",
    updatedAt: "2026-12-01T10:00:00.000Z",
    leadIds: [],
    memberCount: 1,
    isMember: false,
    ...fields,
  });
  const ANA = id("0c21");
  const night = team(id("0d01"), "Night desk", {
    leadIds: [ANA],
    isMember: true,
  });
  const sports = team(id("0d02"), "Sports", { isMember: true });
  const other = team(id("0d03"), "Other");

  it("are the active teams the person is in, by name, from the list alone", async () => {
    const asked: unknown[] = [];
    const server = (teams: TeamSummary[]) =>
      (async (route: unknown, input: unknown) => {
        asked.push([route, input]);
        return { teams };
      }) as Api;
    expect(await myTeams(server([night, other, sports]))).toEqual([
      night,
      sports,
    ]);
    expect(asked).toEqual([
      [teamRoutes.listTeams, { query: { archived: "exclude" } }],
    ]);
    expect(await myTeams(server([other]))).toEqual([]);
  });

  it("show each team with its leads, with nothing to press, or nothing at all", async () => {
    const render = async (teams: TeamSummary[], locale: Locale) => {
      const i18n = await createI18n(locale, []);
      const { I18nextProvider } = await import("react-i18next");
      return renderToString(
        <I18nextProvider i18n={i18n}>
          <MyTeams teams={teams} people={new Map([[ANA, "Ana"]])} />
        </I18nextProvider>,
      );
    };
    const html = await render([night, sports], "en");
    expect(html).toContain(">My teams<");
    expect(html).toContain("Night desk");
    expect(html).toMatch(/Leads: \u2068?Ana/);
    expect(html).toContain("No lead");
    expect(html).not.toMatch(/<(a|button) /);
    expect(await render([night], "ar")).toContain(">فرقي<");
    expect(await render([], "en")).toBe("");
  });
});

describe("the account menu's helpers", () => {
  it("offer the languages in the row up to three", () => {
    expect([2, 3, 4, 5].map((count) => languagesFit(count))).toEqual([
      true,
      true,
      false,
      false,
    ]);
  });

  it("write a person's initials in both scripts", () => {
    expect(personInitials("Sara Karimzadeh-Haddad")).toBe("SK");
    expect(personInitials("Hassan Abdelrahman Al-Mansouri")).toBe("HA");
    expect(personInitials(" sara ")).toBe("S");
    // Arabic letters join, so one stands alone.
    expect(personInitials("نور الهدى حسيني")).toBe("ن");
    expect(personInitials("")).toBe("");
  });
});
