// The update button (#49): offered while the server runs another build than
// the page, and never in a way that could loop. Pressing it in a browser is
// checked in layout/shell-browser.test.ts.
import {
  accountRoutes,
  type Bootstrap,
  type SessionUser,
  bootstrapRoutes,
  notificationRoutes,
} from "@mediaapp/shared";
import { createMemoryHistory } from "@tanstack/react-router";
import { renderToString } from "react-dom/server";
import type { Api } from "./api.ts";
import { App, open } from "./app.tsx";
import { MAIN, inWorkspace } from "./fixtures/workspaces.ts";
import { createI18n } from "./i18n.ts";
import type { Store } from "./preferences.ts";
import { createUpdates } from "./updates.ts";

/** A tab's storage, which outlives a reload of its page. */
function tab(): Store {
  const kept = new Map<string, string>();
  return {
    getItem: (key) => kept.get(key) ?? null,
    setItem: (key, value) => void kept.set(key, value),
    removeItem: (key) => void kept.delete(key),
  };
}

const page = (build: string | undefined, store: Store | undefined = tab()) => {
  const reload = vi.fn();
  return { updates: createUpdates({ build, store, reload }), reload };
};

describe("whether an update is offered", () => {
  it("offers it once the server's build differs from the page's", () => {
    const { updates, reload } = page("one");
    const listener = vi.fn();
    updates.subscribe(listener);
    expect(updates.offered()).toBe(false);
    updates.saw("one");
    expect(updates.offered()).toBe(false);
    expect(listener).toHaveBeenCalledTimes(0);
    updates.saw("two");
    updates.saw("two");
    expect(updates.offered()).toBe(true);
    expect(listener).toHaveBeenCalledTimes(1);
    // The app never reloads on its own.
    expect(reload).toHaveBeenCalledTimes(0);
  });

  it("takes the offer back when the server returns to the page's build", () => {
    const { updates } = page("one");
    updates.saw("two");
    updates.saw("one");
    expect(updates.offered()).toBe(false);
  });

  it("never offers it in a development build, on either side", () => {
    const web = page(undefined).updates;
    web.saw("two");
    expect(web.offered()).toBe(false);
    const server = page("one").updates;
    server.saw(undefined);
    expect(server.offered()).toBe(false);
  });

  it("does not offer the same build again after a reload that changed nothing", () => {
    const store = tab();
    const first = page("one", store);
    first.updates.saw("two");
    first.updates.apply();
    expect(first.reload).toHaveBeenCalledTimes(1);
    // The old page came back.
    const second = page("one", store).updates;
    second.saw("two");
    expect(second.offered()).toBe(false);
    // A later build is offered.
    second.saw("three");
    expect(second.offered()).toBe(true);
  });

  it("offers it in another tab that still shows the older app", () => {
    const pressed = page("one");
    pressed.updates.saw("two");
    pressed.updates.apply();
    const other = page("one").updates;
    other.saw("two");
    expect(other.offered()).toBe(true);
  });

  it("works while the browser blocks storage", () => {
    const { updates, reload } = page("one", undefined);
    updates.saw("two");
    updates.apply();
    expect(reload).toHaveBeenCalledTimes(1);
  });
});

describe("the update button in the shell", () => {
  const user: SessionUser = {
    id: "0198f2c4-7b8e-7a51-9b3c-2f4d6e8a0c13",
    name: "Ana",
    email: "ana@example.com",
  };
  const bootstrap: Bootstrap = {
    orgId: "0198f2c4-7b8e-7a51-9b3c-2f4d6e8a0c12",
    orgName: "Northern Studio",
    role: "member",
    primaryOwner: false,
    modules: [],
    permissions: [],
    emailSettings: false,
    ...inWorkspace(MAIN),
    manageMembersIn: [],
    leadsTeam: false,
    severalWorkspaces: false,
  };

  /** Opens the app at Home, against a server that runs `build`. */
  const opened = async (locale: "en" | "ar", build: string) => {
    const i18n = await createI18n(locale, []);
    const { updates } = page("one");
    const asked: unknown[] = [];
    const api = (async (route: unknown) => {
      asked.push(route);
      if (route === notificationRoutes.countUnread) return { count: 0, build };
      if (route === bootstrapRoutes.getBootstrap) return bootstrap;
      throw new Error("not expected");
    }) as Api;
    const { router } = await open(
      {
        i18n,
        modules: [],
        api,
        updates,
        history: createMemoryHistory({ initialEntries: ["/"] }),
      },
      { status: "ready", user, bootstrap: { ...bootstrap, build } },
    );
    if (!router) throw new Error("not open");
    return {
      html: () => renderToString(<App i18n={i18n} router={router} />),
      unread: router.options.context.unread,
      updates,
      asked,
    };
  };

  it("is above the inbox, in both languages, from the first response on", async () => {
    for (const [locale, label] of [
      ["en", "Update"],
      ["ar", "تحديث"],
    ] as const) {
      const { html, asked } = await opened(locale, "two");
      expect(html()).toMatch(
        new RegExp(`</nav>.*aria-label="${label}".*data-inbox-trigger`, "s"),
      );
      // Opening the app asked nothing for it: Home asks who to name.
      expect(asked).toEqual([accountRoutes.listMemberNames]);
    }
  });

  it("is absent while the builds are the same", async () => {
    const { html } = await opened("en", "one");
    expect(html()).not.toContain('data-update=""');
  });

  it("learns the server's build from the unread count", async () => {
    const { unread, updates } = await opened("en", "two");
    updates.saw("one");
    await unread?.refresh();
    expect(updates.offered()).toBe(true);
  });
});
