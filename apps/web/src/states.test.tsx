// What the core pages show with nothing to show, while something is on its
// way, and when it did not arrive (#73). No browser is needed: the router
// loads routes in memory and React renders to a string. What only a browser
// can show (the wait before the loading line, the page before the app) is
// checked by hand.
import { readFileSync } from "node:fs";
import { type Bootstrap, type Locale, accountRoutes } from "@mediaapp/shared";
import { Logo, type WebModule, defineWebModule } from "@mediaapp/ui";
import { createMemoryHistory, createRoute } from "@tanstack/react-router";
import { renderToString } from "react-dom/server";
import { type Api, ApiError } from "./api.ts";
import { App } from "./app.tsx";
import notes from "./fixtures/notes/index.ts";
import { MAIN, inWorkspace } from "./fixtures/workspaces.ts";
import { createI18n, loadModuleMessages } from "./i18n.ts";
import { loadLanguage } from "./language.ts";
import { Loading } from "./pages/states.tsx";
import { createAppRouter } from "./router.tsx";

const nothingOn: Bootstrap = {
  orgId: "0198f2c4-7b8e-7a51-9b3c-2f4d6e8a0c12",
  orgName: "Northern Studio",
  role: "owner",
  primaryOwner: true,
  modules: [],
  permissions: [],
  emailSettings: false,
  workspaces: [],
  workspace: null,
  manageMembersIn: [],
  leadsTeam: false,
  severalWorkspaces: false,
};

async function renderAt(
  path: string,
  bootstrap: Bootstrap,
  modules: readonly WebModule[] = [notes],
  locale: Locale = "en",
  api?: Api,
) {
  const i18n = await createI18n(locale, modules);
  await loadModuleMessages(i18n, bootstrap.modules);
  const router = createAppRouter({
    modules,
    bootstrap,
    ...(api ? { api } : {}),
    history: createMemoryHistory({ initialEntries: [path] }),
  });
  await router.load();
  return { router, html: renderToString(<App i18n={i18n} router={router} />) };
}

/** The page on the sheet, without the rail around it. */
function sheet(html: string): string {
  const [, main = ""] = /<main[^>]*>(.*)<\/main>/s.exec(html) ?? [];
  return main;
}

/** A module with one page, which fails the way it is told to. */
function faulty(options: {
  loader?: () => never;
  messages?: () => Promise<Record<string, string>>;
}): WebModule {
  const messages =
    options.messages ?? (() => Promise.resolve({ "faulty.name": "Faulty" }));
  return defineWebModule({
    id: "faulty",
    routes: (parent) => [
      createRoute({
        getParentRoute: () => parent,
        path: "page",
        ...(options.loader ? { loader: options.loader } : {}),
        component: () => null,
      }),
    ],
    messages: { en: messages, ar: messages },
  });
}

describe("the states of the core pages", () => {
  it("lists on Home what the person can open, by name", async () => {
    const on = {
      ...nothingOn,
      role: "member" as const,
      modules: ["notes"],
      ...inWorkspace(MAIN),
    };
    const one = sheet((await renderAt("/", on)).html);
    expect(one).toMatch(/<a[^>]*href="\/w\/0\/notes\/list"[^>]*>.*Notes/s);
    // Not what their permissions leave out.
    expect(one).not.toContain("Note settings");
    expect(one).not.toContain("empty-state");
    const both = sheet(
      (await renderAt("/", { ...on, permissions: ["notes.admin"] })).html,
    );
    expect(both.match(/<a /g)).toHaveLength(2);
    // An entry without an icon shows its label's first letter, as the rail does.
    expect(both).toMatch(/<span aria-hidden="true">N<\/span>.*Note settings/s);
  });

  it("leads the primary owner to the modules when nothing is turned on", async () => {
    const html = sheet((await renderAt("/", nothingOn)).html);
    expect(html).toMatch(/<h2[^>]*>Nothing to open yet<\/h2>/);
    expect(html).toMatch(
      /<a[^>]*href="\/settings\/modules"[^>]*>Open Modules<\/a>/,
    );
    const off = sheet((await renderAt("/", nothingOn, [faulty({})])).html);
    expect(off).toContain("Turn on the ones this organization uses.");
    // Turned on, but with no entry for this person: the modules that are
    // on are not the ones to turn on.
    const on = { ...nothingOn, modules: ["faulty"] };
    const noEntry = sheet((await renderAt("/", on, [faulty({})])).html);
    expect(noEntry).toContain("Nothing to open yet");
    expect(noEntry).not.toContain("Turn on the ones this organization uses.");
    expect(noEntry).toContain("The modules that are on have nothing");
    expect(noEntry).toMatch(/<a[^>]*href="\/settings\/modules"/);
  });

  it("names the primary owner to everyone else, and offers nothing to press", async () => {
    const names = (async (route: unknown) => {
      if (route !== accountRoutes.listMemberNames) throw new Error("not that");
      return {
        members: [
          { userId: "1", name: "Omar K.", primaryOwner: false },
          { userId: "2", name: "Zainab M.", primaryOwner: true },
        ],
      };
    }) as Api;
    const down = (() =>
      Promise.reject(new ApiError(503, "error.service.unavailable"))) as Api;
    for (const role of ["owner", "admin", "member"] as const) {
      const other = {
        ...nothingOn,
        role,
        primaryOwner: false,
        ...inWorkspace(MAIN),
      };
      const said = async (locale: Locale, api: Api) =>
        sheet((await renderAt("/", other, [notes], locale, api)).html);
      const html = await said("en", names);
      expect(html).toContain(
        "\u2068Zainab M.\u2069, the primary owner of this organization, decides",
      );
      expect(html).not.toContain("<a ");
      expect(html).not.toContain("<button");
      expect(await said("ar", names)).toContain(
        "\u2068Zainab M.\u2069، المالك الأساسي لهذه المؤسسة",
      );
      // The names could not be read: the page still opens.
      expect(await said("en", down)).toContain(
        "The primary owner of this organization decides",
      );
    }
    const member = {
      ...nothingOn,
      role: "member" as const,
      primaryOwner: false,
      ...inWorkspace(MAIN),
    };
    const arabic = sheet((await renderAt("/", member, [notes], "ar")).html);
    expect(arabic).toMatch(/<h2[^>]*>لا شيء لفتحه بعد<\/h2>/);
    expect(arabic).not.toContain("<a ");
  });

  it("tells a member in no workspace so on Home, in place of which modules are on", async () => {
    const member = {
      ...nothingOn,
      role: "member" as const,
      modules: ["notes"],
      ...inWorkspace(null),
    };
    const html = sheet((await renderAt("/", member)).html);
    expect(html).toMatch(/<h1[^>]*>Home<\/h1>/);
    expect(html).toMatch(/<h2[^>]*>You are not in a workspace yet<\/h2>/);
    expect(html).not.toContain("decides which modules are on");
    expect(html).not.toContain("<a ");
    const arabic = sheet((await renderAt("/", member, [notes], "ar")).html);
    expect(arabic).toContain("لم تُضَف إلى مساحة عمل بعد");
    expect(arabic).not.toContain("<a ");
  });

  it("offers the way back from an address that leads nowhere", async () => {
    const html = sheet((await renderAt("/nowhere", nothingOn)).html);
    expect(html).toMatch(/<h1[^>]*>Page not found<\/h1>/);
    expect(html).toMatch(/<a[^>]*href="\/"[^>]*>Go to Home<\/a>/);
    const arabic = await renderAt("/nowhere", nothingOn, [notes], "ar");
    expect(sheet(arabic.html)).toMatch(
      /<a[^>]*href="\/"[^>]*>الذهاب إلى الصفحة الرئيسية<\/a>/,
    );
  });

  it("says why a module's page failed, with nothing written by the module", async () => {
    const on = { ...nothingOn, modules: ["faulty"], ...inWorkspace(MAIN) };
    // The server's refusal: its own sentence, and asking again in place.
    const refused = faulty({
      loader: () => {
        throw new ApiError(503, "error.service.unavailable");
      },
    });
    const first = sheet(
      (await renderAt("/w/0/faulty/page", on, [refused])).html,
    );
    expect(first).toMatch(/role="alert"[^>]*>The service is not available/);
    expect(first).toMatch(/<button[^>]*>Try again<\/button>/);
    // The page's code did not arrive: only loading the app again clears that.
    const broken = faulty({
      loader: () => {
        throw new TypeError("Failed to fetch dynamically imported module");
      },
    });
    const second = sheet(
      (await renderAt("/w/0/faulty/page", on, [broken])).html,
    );
    expect(second).toMatch(
      /role="alert"[^>]*>This page did not arrive\. Check your connection/,
    );
    expect(second).toMatch(/<button[^>]*>Load again<\/button>/);
    // Never what the error itself says.
    expect(second).not.toContain("dynamically imported");
    const arabic = await renderAt("/w/0/faulty/page", on, [broken], "ar");
    expect(sheet(arabic.html)).toMatch(/<button[^>]*>تحميل من جديد<\/button>/);
    // The frame stays: the rail is still there to leave by.
    expect(arabic.html).toContain("<aside");
    // A fault in the page says nothing of the connection.
    const wrong = faulty({
      loader: () => {
        throw new TypeError("x is undefined");
      },
    });
    const third = sheet((await renderAt("/w/0/faulty/page", on, [wrong])).html);
    expect(third).toMatch(/role="alert"[^>]*>This page could not be shown/);
    expect(third).not.toContain("connection");
  });

  it("gives every page the same line while it waits", async () => {
    const { router } = await renderAt("/", nothingOn);
    expect(router.options.defaultPendingComponent).toBe(Loading);
  });

  it("still opens when one module's messages do not arrive", async () => {
    // Only the app's own messages are required to open (checked by hand:
    // they cannot be taken away here). A module without its messages is
    // shown by its keys; the app, and the page that turns the module off,
    // stay open to everyone.
    const offline = faulty({
      messages: () => Promise.reject(new Error("offline")),
    });
    const on = { ...nothingOn, modules: ["faulty"] };
    const i18n = await createI18n("en", [offline]);
    await loadModuleMessages(i18n, ["faulty"]);
    expect(i18n.t("faulty.name", { ns: "faulty" })).toBe("faulty.name");
    const { html } = await renderAt("/", on, [offline]);
    expect(html).toMatch(/<h1[^>]*>Home<\/h1>/);
    expect(html).toContain('href="/settings/members"');
    const arrived = await createI18n("en", [faulty({})]);
    await loadModuleMessages(arrived, ["faulty"]);
    expect(arrived.t("faulty.name", { ns: "faulty" })).toBe("Faulty");
  });

  it("loads a language's messages before it is shown, and asks again for what failed", async () => {
    let tries = 0;
    const flaky = faulty({
      messages: () => {
        tries += 1;
        return tries === 2
          ? Promise.reject(new Error("offline"))
          : Promise.resolve({ "faulty.name": "Faulty" });
      },
    });
    const i18n = await createI18n("en", [flaky]);
    await loadModuleMessages(i18n, ["faulty"]);
    // Arabic: the app's own arrive, the module's do not.
    expect(await loadLanguage(i18n, "ar")).toBe(true);
    expect(i18n.hasResourceBundle("ar", "app")).toBe(true);
    expect(i18n.hasResourceBundle("ar", "faulty")).toBe(false);
    // Chosen again, what failed is asked for again.
    expect(await loadLanguage(i18n, "ar")).toBe(true);
    expect(i18n.hasResourceBundle("ar", "faulty")).toBe(true);
    // Nothing of it is shown until the language is changed.
    expect(i18n.language).toBe("en");
    // Without the app's own messages the language cannot be shown.
    const reloadResources = vi.fn(() => Promise.resolve());
    const without = {
      options: { ns: ["app", "ui"] },
      hasResourceBundle: () => false,
      reloadResources,
    };
    expect(await loadLanguage(without as never, "ar")).toBe(false);
    expect(reloadResources).toHaveBeenCalledWith(["ar"], ["app", "ui"]);
  });

  it("shows the logo before the app, and a notice in both languages if it never comes", () => {
    const page = readFileSync(
      new URL("../index.html", import.meta.url),
      "utf8",
    );
    // Next to the root, which is empty until the app renders, and hidden
    // while the root has anything in it: a first render that throws leaves
    // the root empty again, and the notice is still there to be shown.
    expect(page).toMatch(
      /<div id="root" class="isolate"><\/div>\s*(<!--.*?-->\s*)?<div id="boot">/s,
    );
    expect(page).toMatch(/#root:not\(:empty\) \+ #boot \{\s*display: none;/);
    const [, boot = ""] =
      /<div id="boot">(.*)<\/div>\s*<script type="module"/s.exec(page) ?? [];
    const shapes = (html: string) =>
      [...html.matchAll(/ d="([^"]+)"/g)].map(([, shape]) => shape);
    // The same mark as the Logo component draws.
    expect(shapes(boot)).toEqual(shapes(renderToString(<Logo />)));
    expect(shapes(boot)).toHaveLength(3);
    // The notice waits hidden, and is announced when it is shown.
    expect(boot).toMatch(/<div id="boot-failed" role="alert" hidden>/);
    expect(boot).toMatch(/<p lang="en" dir="ltr">\s*MediaApp could not load/);
    expect(boot).toMatch(/<p lang="ar" dir="rtl">\s*تعذّر تحميل MediaApp/);
    // The logo's wait is a timer: the app's styles switch every animation
    // off for people who ask for less motion, and it would never appear.
    expect(page).not.toMatch(/animation\s*:|@keyframes/);
    expect(page).toContain("setTimeout(showLogo, 1000)");
    // The button keeps an edge and a fill of its own under the app's styles.
    expect(page).toMatch(/#boot button \{[^}]*border: 1px solid ButtonBorder/);
    expect(page).toMatch(/#boot button \{[^}]*background: ButtonFace/);
    // What shows it is in the page itself, and listens before the app's
    // code is asked for: the build moves that code's tag into the head.
    const listens = page.search(/addEventListener\(\s*"error"/);
    expect(listens).toBeGreaterThan(-1);
    expect(listens).toBeLessThan(page.indexOf("</head>"));
    // A file counts only when it is the app's code or styles; a rejection
    // the app may still handle does not count at all.
    expect(page).toContain(
      `target.matches('script[type="module"], link[rel="stylesheet"]')`,
    );
    expect(page).not.toContain("unhandledrejection");
  });
});
