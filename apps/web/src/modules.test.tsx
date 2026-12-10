// Web module manifests, the bootstrap response and lazy routes (#17; module
// contract, sections 7 and 14). No browser is needed: the router loads
// routes in memory and React renders to a string.
import type { Bootstrap, Locale } from "@mediaapp/shared";
import { createMemoryHistory } from "@tanstack/react-router";
import { StickyNoteIcon } from "lucide-react";
import { renderToString } from "react-dom/server";
import { App } from "./app.tsx";
import { fetchBootstrap } from "./bootstrap.ts";
import billing from "./fixtures/billing/index.ts";
import { loads } from "./fixtures/loads.ts";
import notes from "./fixtures/notes/index.ts";
import { createI18n, loadModuleMessages } from "./i18n.ts";
import { navigationFor } from "./navigation.ts";
import { createAppRouter } from "./router.tsx";

const installed = [notes, billing];

/** Notes on, billing off; the user may not change note settings. */
const bootstrap: Bootstrap = {
  orgId: "0198f2c4-7b8e-7a51-9b3c-2f4d6e8a0c12",
  role: "member",
  modules: ["notes"],
  permissions: [],
};

async function renderAt(path: string, locale: Locale = "en") {
  const i18n = await createI18n(locale, installed);
  await loadModuleMessages(i18n, bootstrap.modules);
  const router = createAppRouter({
    modules: installed,
    bootstrap,
    history: createMemoryHistory({ initialEntries: [path] }),
  });
  await router.load();
  const html = renderToString(<App i18n={i18n} router={router} />);
  return { router, html };
}

describe("web modules", () => {
  beforeEach(() => {
    loads.length = 0;
  });

  it("gives a disabled module no navigation entry", async () => {
    expect(navigationFor(installed, bootstrap)).toEqual([
      {
        moduleId: "notes",
        key: "notes.nav.list",
        path: "/notes/list",
        icon: StickyNoteIcon,
      },
    ]);
    const { html } = await renderAt("/");
    expect(html).toContain('href="/notes/list"');
    expect(html).toContain('aria-label="Notes"');
    expect(html).not.toContain("/billing");
    expect(html).not.toContain("Invoices");
  });

  it("hides an entry whose permission the user lacks", () => {
    expect(
      navigationFor(installed, { ...bootstrap, permissions: ["notes.admin"] }),
    ).toHaveLength(2);
  });

  it("gives a disabled module no route, and never requests its code", async () => {
    const { router, html } = await renderAt("/billing/list");
    expect(router.state.matches.map((match) => match.routeId)).toEqual([
      "__root__",
    ]);
    expect(Object.keys(router.routesById)).not.toContain("/billing/list");
    expect(html).toContain("This page does not exist");
    expect(loads.filter((name) => name.startsWith("billing"))).toEqual([]);
  });

  it("downloads an enabled module's page only when it is visited", async () => {
    await renderAt("/");
    expect(loads).not.toContain("notes.page");

    const { router, html } = await renderAt("/notes/list");
    expect(router.state.matches.at(-1)?.routeId).toBe("/notes/list");
    expect(loads).toContain("notes.page");
    expect(html).toContain("All notes");
  });

  it("loads an enabled module's messages in both languages, and none of a disabled one", async () => {
    const i18n = await createI18n("ar", installed);
    await loadModuleMessages(i18n, bootstrap.modules);
    expect(loads).toEqual(["notes.ar"]);
    expect(i18n.t("notes.nav.list", { ns: "notes" })).toBe("الملاحظات");
    expect(i18n.t("app.nav.home")).toBe("الصفحة الرئيسية");

    // Arabic has six plural forms.
    const count = (n: number) =>
      i18n.t("notes.count", { ns: "notes", count: n });
    expect([0, 1, 2, 3, 11, 100].map(count)).toEqual([
      "لا ملاحظات",
      "ملاحظة واحدة",
      "ملاحظتان",
      "3 ملاحظات",
      "11 ملاحظة",
      "100 ملاحظة",
    ]);

    await i18n.changeLanguage("en");
    expect(loads).toEqual(["notes.ar", "notes.en"]);
    expect(i18n.t("notes.nav.list", { ns: "notes" })).toBe("Notes");
    expect(i18n.t("notes.count", { ns: "notes", count: 2 })).toBe("2 notes");
  });

  it("loads the shared components' own messages with the app's", async () => {
    const i18n = await createI18n("ar", installed);
    expect(i18n.t("ui.dialog.close", { ns: "ui" })).toBe("إغلاق");
    await i18n.changeLanguage("en");
    expect(i18n.t("ui.dialog.close", { ns: "ui" })).toBe("Close");
  });

  it("renders in Arabic", async () => {
    const { html } = await renderAt("/notes/list", "ar");
    expect(html).toContain("كل الملاحظات");
    expect(html).toContain('aria-label="الملاحظات"');
  });
});

describe("fetchBootstrap", () => {
  const answer = (status: number, body: unknown) => async () =>
    new Response(JSON.stringify(body), { status });

  it("returns the parsed response", async () => {
    expect(await fetchBootstrap(answer(200, bootstrap))).toEqual(bootstrap);
  });

  it("returns null without a session or a selected organization", async () => {
    expect(await fetchBootstrap(answer(401, {}))).toBeNull();
    expect(await fetchBootstrap(answer(409, {}))).toBeNull();
  });

  it("throws on other failures and on a malformed response", async () => {
    await expect(fetchBootstrap(answer(500, {}))).rejects.toThrow("500");
    await expect(
      fetchBootstrap(answer(200, { ...bootstrap, modules: "notes" })),
    ).rejects.toThrow();
  });
});
