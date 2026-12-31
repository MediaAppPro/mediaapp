// The app shell (#47): the icon rail, the sheet, and the entries that are
// always there. React renders to a string; what only a browser shows (the
// menu, the tooltips, the sliding indicator's place, switching language and
// colour scheme) is checked by hand in Chrome.
import { ROLES, type Bootstrap, type Locale } from "@mediaapp/shared";
import { createMemoryHistory } from "@tanstack/react-router";
import { renderToString } from "react-dom/server";
import { App } from "./app.tsx";
import billing from "./fixtures/billing/index.ts";
import notes from "./fixtures/notes/index.ts";
import { MAIN, inWorkspace } from "./fixtures/workspaces.ts";
import { createI18n, loadModuleMessages } from "./i18n.ts";
import { createAppRouter } from "./router.tsx";

const installed = [notes, billing];

const member: Bootstrap = {
  orgId: "0198f2c4-7b8e-7a51-9b3c-2f4d6e8a0c12",
  orgName: "Northern Studio",
  role: "member",
  primaryOwner: false,
  modules: ["notes"],
  permissions: [],
  emailSettings: false,
  ...inWorkspace(MAIN),
  manageMembersIn: [],
  leadsTeam: false,
  severalWorkspaces: false,
};

async function renderAt(
  path: string,
  bootstrap: Bootstrap = member,
  locale: Locale = "en",
) {
  const i18n = await createI18n(locale, installed);
  await loadModuleMessages(i18n, bootstrap.modules);
  const router = createAppRouter({
    modules: installed,
    bootstrap,
    history: createMemoryHistory({ initialEntries: [path] }),
  });
  await router.load();
  return renderToString(<App i18n={i18n} router={router} />);
}

/** The opening tag of the first element that carries `attribute`. */
function tagWith(html: string, attribute: string): string {
  const [tag = ""] =
    new RegExp(`<[a-z]+ (?:[^>]* )?${attribute}[^>]*>`).exec(html) ?? [];
  return tag;
}

describe("the app shell", () => {
  it("frames the page: a rail, and the page on the sheet", async () => {
    const html = await renderAt("/");
    expect(html).toContain('data-slot="entrance"');
    expect(html).toMatch(/<aside[^>]*>.*<\/aside><main[^>]*>/s);
    expect(html).toContain('data-slot="logo"');
    expect(tagWith(html, 'aria-label="MediaApp"')).toContain('href="/"');
    expect(html).toMatch(
      /<main[^>]*>.*<header data-slot="page-header"[^>]*>.*<h1[^>]*>Home</s,
    );
  });

  it("lists Home and the enabled modules' entries as named icons", async () => {
    const html = await renderAt("/");
    expect(html).toContain('<nav aria-label="Main"');
    const home = tagWith(html, 'aria-label="Home"');
    expect(home).toContain('href="/"');
    const entry = tagWith(html, 'aria-label="Notes"');
    expect(entry).toContain('href="/w/0/notes/list"');
    // The manifest's icon, hidden from screen readers; the label names it.
    expect(html).toMatch(
      /aria-label="Notes"[^>]*><svg[^>]*lucide-sticky-note[^>]*aria-hidden="true"/,
    );
    expect(html).not.toContain("billing");
  });

  it("shows the label's first letter for an entry without an icon", async () => {
    const html = await renderAt("/", {
      ...member,
      permissions: ["notes.admin"],
    });
    expect(html).toMatch(
      /aria-label="Note settings"[^>]*><span aria-hidden="true">N<\/span>/,
    );
  });

  it("marks the current page, for the sliding indicator to find", async () => {
    const current = (html: string) =>
      [...html.matchAll(/<a [^>]*aria-current="page"[^>]*>/g)]
        .map(([tag]) => /aria-label="([^"]+)"/.exec(tag)?.[1])
        // The logo also links to "/"; the indicator lives in the nav list.
        .filter((label) => label !== "MediaApp");
    expect(current(await renderAt("/"))).toEqual(["Home"]);
    expect(current(await renderAt("/w/0/notes/list"))).toEqual(["Notes"]);
    const html = await renderAt("/w/0/notes/list");
    expect(html.match(/data-slot="sliding-indicator"/g)).toHaveLength(1);
    expect(html).toMatch(
      /<ul[^>]*>(?:<li>.*?<\/li>)+<span[^>]*data-slot="sliding-indicator"[^>]*><\/span><\/ul>/s,
    );
  });

  it("keeps the inbox and the account at the end of the rail, and no report icons", async () => {
    // The bug report and feedback entries are in the account menu, which a
    // browser opens; whatever the role, and with no module turned on.
    for (const role of ROLES) {
      const html = await renderAt("/", { ...member, role, modules: [] });
      const rail = html.slice(0, html.indexOf("</aside>"));
      expect(rail).not.toContain('aria-label="Report a bug"');
      expect(rail).not.toContain('aria-label="Send feedback"');
      expect(tagWith(rail, 'aria-label="Account"')).toContain("<button");
      expect(rail).toMatch(
        /<\/nav>.*aria-label="Inbox"[^>]*>.*aria-label="Account"/s,
      );
    }
  });

  it("renders in Arabic", async () => {
    const html = await renderAt("/w/0/notes/list", member, "ar");
    expect(html).toContain('<nav aria-label="الرئيسية"');
    expect(html).toContain('aria-label="الصفحة الرئيسية"');
    expect(html).toContain('aria-label="الإشعارات"');
    expect(html).toContain('aria-label="الحساب"');
    expect(html).toContain(">كل الملاحظات<");
  });

  it("names a missing page on the sheet", async () => {
    const html = await renderAt("/billing/list");
    expect(html).toContain(">Page not found<");
    expect(html).toContain("This page does not exist");
  });
});
