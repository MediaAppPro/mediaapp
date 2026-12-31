// The workspace the app works in (#105, step 12): the switcher, the
// workspace header, the choice kept per tab and remembered per user, the
// fallback from a stale choice, "No workspace yet", and workspace numbers
// in addresses. React renders to a string; the menu and the sheet, which
// only a browser opens, are checked by hand on layout.html.
import {
  type Bootstrap,
  ITEM_PERMISSIONS,
  type Locale,
  type SessionUser,
  type VisibleWorkspace,
  WORKSPACE_HEADER,
  bootstrapRoutes,
} from "@mediaapp/shared";
import { createMemoryHistory, isRedirect } from "@tanstack/react-router";
import { renderToString } from "react-dom/server";
import { createApi } from "./api.ts";
import { App, open } from "./app.tsx";
import billing from "./fixtures/billing/index.ts";
import notes from "./fixtures/notes/index.ts";
import {
  ARCHIVED,
  MAIN,
  NEWS,
  SPORT,
  inWorkspace,
} from "./fixtures/workspaces.ts";
import { createI18n, loadModuleMessages } from "./i18n.ts";
import type { Store } from "./preferences.ts";
import {
  createAppRouter,
  enterWorkspace,
  intoWorkspace,
  toHome,
} from "./router.tsx";
import { readBootstrap, settleWorkspace } from "./session.ts";
import {
  initialsOf,
  workspaceManagement,
} from "./shell/workspace-switcher.tsx";
import {
  TAB_WORKSPACE_KEY,
  createWorkspaceChoice,
  pathInWorkspace,
  pickWorkspace,
  switchedPath,
  workspaceNumberIn,
  workspacePath,
} from "./workspace-choice.ts";

const installed = [notes, billing];

const user: SessionUser = {
  id: "0198f2c4-7b8e-7a51-9b3c-2f4d6e8a0c01",
  name: "Zainab M.",
  email: "zainab@example.com",
};

const member = (
  workspaces: Pick<Bootstrap, "workspaces" | "workspace">,
): Bootstrap => ({
  orgId: "0198f2c4-7b8e-7a51-9b3c-2f4d6e8a0c12",
  orgName: "Northern Studio",
  role: "member",
  primaryOwner: false,
  modules: ["notes"],
  permissions: [ITEM_PERMISSIONS.read],
  emailSettings: false,
  manageMembersIn: [],
  leadsTeam: false,
  severalWorkspaces: false,
  ...workspaces,
});

const SEVERAL = [MAIN, NEWS, SPORT, ARCHIVED];

/** A storage in memory, as a tab's or the device's. */
function memoryStore(): Store & { values: Map<string, string> } {
  const values = new Map<string, string>();
  return {
    values,
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => void values.set(key, value),
    removeItem: (key) => void values.delete(key),
  };
}

async function renderAt(
  path: string,
  bootstrap: Bootstrap,
  options: { locale?: Locale; switchWorkspace?: (id: string) => void } = {},
) {
  const i18n = await createI18n(options.locale ?? "en", installed);
  await loadModuleMessages(i18n, bootstrap.modules);
  const router = createAppRouter({
    modules: installed,
    bootstrap,
    ...(options.switchWorkspace
      ? { switchWorkspace: options.switchWorkspace }
      : {}),
    history: createMemoryHistory({ initialEntries: [path] }),
  });
  await router.load();
  return { router, html: renderToString(<App i18n={i18n} router={router} />) };
}

/**
 * The server, made up: it answers the bootstrap for the workspace the
 * request names, and refuses one the person cannot open. It records the
 * workspace each request named.
 */
function fakeServer(openable: readonly string[], list = SEVERAL) {
  const named: (string | null)[] = [];
  const fetcher = (async (_address: string, init?: RequestInit) => {
    const headers = (init?.headers ?? {}) as Record<string, string>;
    const id = headers[WORKSPACE_HEADER] ?? null;
    named.push(id);
    if (id !== null && !openable.includes(id)) {
      return new Response(
        JSON.stringify({ code: "error.workspace.unavailable", params: {} }),
        { status: 403 },
      );
    }
    const current = list.find((one) => one.id === id) ?? null;
    return new Response(
      JSON.stringify(
        member({
          workspaces: list.filter(
            (one) => openable.includes(one.id) || one.archived,
          ),
          workspace: current && { id: current.id, number: current.number },
        }),
      ),
      { status: 200 },
    );
  }) as typeof fetch;
  return { fetcher, named };
}

describe("the workspace switcher", () => {
  it("is hidden while the person can open one workspace", async () => {
    const one = await renderAt("/", member(inWorkspace(MAIN)));
    expect(one.html).not.toContain("data-workspace-switcher");
    // Another one that is archived does not count.
    const archived = await renderAt(
      "/",
      member(inWorkspace(MAIN, [MAIN, ARCHIVED])),
    );
    expect(archived.html).not.toContain("data-workspace-switcher");
    // Nor on a workspace-level page below the title.
    const page = await renderAt("/w/0/notes/list", member(inWorkspace(MAIN)));
    expect(page.html).not.toContain("data-workspace-switcher");
  });

  it("sits under the logo with the workspace's initials and name", async () => {
    const { html } = await renderAt("/", member(inWorkspace(NEWS, SEVERAL)));
    expect(html).toMatch(
      /aria-label="MediaApp"[^>]*>.*?<\/a><span[^>]*><button[^>]*aria-label="Workspace: Evening News. Switch workspace"[^>]*data-workspace-switcher=""[^>]*><span aria-hidden="true">EN<\/span>/s,
    );
    const arabic = await renderAt("/", member(inWorkspace(MAIN, SEVERAL)), {
      locale: "ar",
    });
    expect(arabic.html).toContain(
      'aria-label="مساحة العمل: مساحة العمل. تبديل مساحة العمل"',
    );
  });

  it("writes initials for both scripts", () => {
    expect(initialsOf("Evening News")).toBe("EN");
    expect(initialsOf("Al-Rafidain Satellite Channel")).toBe("AR");
    expect(initialsOf("sport")).toBe("S");
    expect(initialsOf("  — 2026 desk")).toBe("2D");
    // Arabic letters join, so one stands alone.
    expect(initialsOf("قناة الرافدين")).toBe("ق");
    expect(initialsOf("")).toBe("");
  });

  it("offers the pages that manage workspaces to those who may open them", () => {
    expect(
      workspaceManagement({
        role: "owner",
        workspaces: SEVERAL,
        manageMembersIn: [0, 1, 2, 3],
      }),
    ).toEqual({ workspaces: true, members: [] });
    // Every workspace whose members a member manages, not only the current
    // one, in their order; never an archived one.
    expect(
      workspaceManagement({
        role: "member",
        workspaces: SEVERAL,
        manageMembersIn: [3, 2, 0],
      }),
    ).toEqual({ workspaces: false, members: [MAIN, SPORT] });
    expect(
      workspaceManagement({
        role: "member",
        workspaces: SEVERAL,
        manageMembersIn: [],
      }),
    ).toEqual({ workspaces: false, members: [] });
  });
});

describe("the workspace header", () => {
  it("names the chosen workspace on every request, and none without one", async () => {
    const { fetcher, named } = fakeServer([MAIN.id, NEWS.id]);
    let chosen: string | undefined = NEWS.id;
    const api = createApi(fetcher, () => chosen);
    await api(bootstrapRoutes.getBootstrap);
    chosen = undefined;
    await api(bootstrapRoutes.getBootstrap);
    // One request can name another, or none.
    chosen = NEWS.id;
    await api(bootstrapRoutes.getBootstrap, { workspace: MAIN.id });
    await api(bootstrapRoutes.getBootstrap, { workspace: null });
    expect(named).toEqual([NEWS.id, null, MAIN.id, null]);
  });
});

describe("the workspace choice", () => {
  it("is kept per tab, and the last one used is remembered per user", () => {
    const device = memoryStore();
    const first = createWorkspaceChoice(memoryStore(), device);
    const second = createWorkspaceChoice(memoryStore(), device);
    first.keep(user.id, NEWS.id);
    second.keep(user.id, SPORT.id);
    expect(first.current()).toBe(NEWS.id);
    expect(second.current()).toBe(SPORT.id);
    expect(first.wanted(user.id)).toEqual({ tab: NEWS.id, device: SPORT.id });
    // A new tab opens where this user worked last; another user does not.
    const fresh = createWorkspaceChoice(memoryStore(), device);
    expect(fresh.current()).toBeUndefined();
    expect(fresh.wanted(user.id)).toEqual({ device: SPORT.id });
    expect(fresh.wanted("someone-else")).toEqual({});
  });

  it("goes with the tab's first request, and is the tab's user's only", () => {
    const tab = memoryStore();
    tab.setItem(TAB_WORKSPACE_KEY, `${user.id} ${NEWS.id}`);
    const choice = createWorkspaceChoice(tab, memoryStore());
    expect(choice.current()).toBe(NEWS.id);
    expect(choice.wanted(user.id)).toEqual({ tab: NEWS.id });
    expect(choice.wanted("someone-else")).toEqual({});
  });

  it("tells the app when the person switches", () => {
    const choice = createWorkspaceChoice(memoryStore(), memoryStore());
    const listener = vi.fn();
    const stop = choice.subscribe(listener);
    choice.keep(user.id, NEWS.id);
    expect(listener).not.toHaveBeenCalled();
    choice.choose(user.id, SPORT.id);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(choice.current()).toBe(SPORT.id);
    stop();
    choice.choose(user.id, NEWS.id);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("prefers the address, then the tab, then the device, then the first open one", () => {
    expect(pickWorkspace(SEVERAL, { number: 2, tab: NEWS.id })).toBe(SPORT);
    expect(pickWorkspace(SEVERAL, { tab: NEWS.id, device: SPORT.id })).toBe(
      NEWS,
    );
    expect(pickWorkspace(SEVERAL, { device: SPORT.id })).toBe(SPORT);
    expect(pickWorkspace(SEVERAL, {})).toBe(MAIN);
    // Archived, removed or mistyped: passed over without a word.
    expect(pickWorkspace(SEVERAL, { number: 3, tab: ARCHIVED.id })).toBe(MAIN);
    expect(pickWorkspace(SEVERAL, { number: 9, tab: "gone" })).toBe(MAIN);
    // A member in no workspace works in none.
    expect(pickWorkspace([], { tab: NEWS.id })).toBeUndefined();
    expect(pickWorkspace([ARCHIVED], {})).toBeUndefined();
  });

  it("falls back from a stale choice without an error page", async () => {
    // The tab chose News, which the person can no longer open.
    const { fetcher, named } = fakeServer([MAIN.id, SPORT.id]);
    const tab = memoryStore();
    tab.setItem(TAB_WORKSPACE_KEY, `${user.id} ${NEWS.id}`);
    const choice = createWorkspaceChoice(tab, memoryStore());
    const api = createApi(fetcher, choice.current);
    // Refused for News: read again naming none.
    const first = await readBootstrap(api);
    expect(named).toEqual([NEWS.id, null]);
    expect(first.workspace).toBeNull();
    // Settled on the first open one, and read again for it.
    const ready = await settleWorkspace(
      api,
      { status: "ready", user, bootstrap: first },
      choice,
      "/items",
    );
    expect(ready.bootstrap.workspace).toEqual({ id: MAIN.id, number: 0 });
    expect(named).toEqual([NEWS.id, null, MAIN.id]);
    expect(choice.current()).toBe(MAIN.id);
    expect(choice.wanted(user.id)).toEqual({ tab: MAIN.id, device: MAIN.id });
  });

  it("opens the app in the settled workspace, the address's first", async () => {
    const { fetcher, named } = fakeServer([MAIN.id, NEWS.id, SPORT.id]);
    const choice = createWorkspaceChoice(memoryStore(), memoryStore());
    const api = createApi(fetcher, choice.current);
    const i18n = await createI18n("en", installed);
    const bootstrap = await readBootstrap(api);
    const opened = await open(
      {
        i18n,
        modules: installed,
        api,
        workspace: choice,
        history: createMemoryHistory({ initialEntries: ["/w/2/notes/list"] }),
      },
      { status: "ready", user, bootstrap },
    );
    expect(named).toEqual([null, SPORT.id]);
    expect(choice.current()).toBe(SPORT.id);
    if (!opened.router) throw new Error("The app did not open.");
    const html = renderToString(<App i18n={i18n} router={opened.router} />);
    expect(html).toContain("All notes");
    expect(html).toContain('href="/w/2/notes/list"');
  });

  it("leaves out a workspace that is refused all the same", async () => {
    // Listed, then taken away before it was read: no loop, no error page,
    // and the next open one is worked in.
    const list = [MAIN, NEWS];
    const { fetcher, named } = fakeServer([MAIN.id], list);
    const listed = (async (address: string, init?: RequestInit) => {
      const answer = await fetcher(address, init);
      if (answer.status !== 200) return answer;
      const body = (await answer.json()) as Bootstrap;
      return new Response(JSON.stringify({ ...body, workspaces: list }));
    }) as typeof fetch;
    const choice = createWorkspaceChoice(memoryStore(), memoryStore());
    choice.keep(user.id, NEWS.id);
    const api = createApi(listed, choice.current);
    const ready = await settleWorkspace(
      api,
      {
        status: "ready",
        user,
        bootstrap: member({ workspaces: list, workspace: null }),
      },
      choice,
      "/",
    );
    expect(named).toEqual([NEWS.id, MAIN.id]);
    expect(ready.bootstrap.workspace).toEqual({ id: MAIN.id, number: 0 });
    expect(ready.bootstrap.workspaces).toEqual([MAIN]);
    expect(choice.current()).toBe(MAIN.id);
  });

  it("works in none when every listed workspace is refused", async () => {
    const list = [MAIN, NEWS];
    const { fetcher, named } = fakeServer([], list);
    const listed = (async (address: string, init?: RequestInit) => {
      const answer = await fetcher(address, init);
      if (answer.status !== 200) return answer;
      const body = (await answer.json()) as Bootstrap;
      return new Response(JSON.stringify({ ...body, workspaces: list }));
    }) as typeof fetch;
    const choice = createWorkspaceChoice(memoryStore(), memoryStore());
    const api = createApi(listed, choice.current);
    const ready = await settleWorkspace(
      api,
      {
        status: "ready",
        user,
        bootstrap: member({ workspaces: list, workspace: null }),
      },
      choice,
      "/",
    );
    expect(named).toEqual([MAIN.id, NEWS.id, null]);
    expect(ready.bootstrap.workspace).toBeNull();
    expect(ready.bootstrap.workspaces).toEqual([]);
    expect(choice.current()).toBeUndefined();
  });
});

describe("losing access to the open workspace", () => {
  it("is forgotten in the tab and on the device, and the app is read again", () => {
    const tab = memoryStore();
    const device = memoryStore();
    const choice = createWorkspaceChoice(tab, device);
    choice.keep(user.id, NEWS.id);
    // No app open yet: nothing would read it again, so nothing changes.
    expect(choice.drop(NEWS.id)).toBe(false);
    expect(choice.current()).toBe(NEWS.id);
    const reload = vi.fn();
    choice.subscribe(reload);
    // The app moved on from it already.
    expect(choice.drop(SPORT.id)).toBe(false);
    expect(reload).not.toHaveBeenCalled();
    expect(choice.drop(NEWS.id)).toBe(true);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(choice.current()).toBeUndefined();
    expect(choice.wanted(user.id)).toEqual({});
    expect(tab.values.size).toBe(0);
    expect(device.values.size).toBe(0);
    // A request that was on its way waits too, and changes nothing more.
    expect(choice.drop(NEWS.id)).toBe(true);
    expect(reload).toHaveBeenCalledTimes(1);
    // Chosen again later, and refused again: dropped again.
    choice.keep(user.id, NEWS.id);
    expect(choice.drop(NEWS.id)).toBe(true);
    expect(reload).toHaveBeenCalledTimes(2);
    expect(choice.current()).toBeUndefined();
  });

  it("drops the choice on the refusal, without an error, and opens the app in another", async () => {
    // News was taken away while the app worked in it.
    const { fetcher, named } = fakeServer([MAIN.id, SPORT.id]);
    const tab = memoryStore();
    const device = memoryStore();
    const choice = createWorkspaceChoice(tab, device);
    choice.keep(user.id, NEWS.id);
    const api = createApi(fetcher, choice.current, choice.drop);
    const i18n = await createI18n("en", installed);
    const history = createMemoryHistory({
      initialEntries: ["/w/1/notes/list"],
    });
    // What Session does on a switch: read the session again and open it.
    const reopened = new Promise<Awaited<ReturnType<typeof open>>>(
      (resolve) => {
        choice.subscribe(() => {
          void readBootstrap(api).then((bootstrap) =>
            resolve(
              open(
                { i18n, modules: installed, api, workspace: choice, history },
                { status: "ready", user, bootstrap },
              ),
            ),
          );
        });
      },
    );
    // A page's request is refused: it waits for the app built anew
    // instead of failing, so no error page is drawn.
    let settled = false;
    void api(bootstrapRoutes.getBootstrap).then(
      () => (settled = true),
      () => (settled = true),
    );
    const opened = await reopened;
    expect(settled).toBe(false);
    // Read again naming none, then in the first open workspace: the
    // address's number is not the person's any more.
    expect(named).toEqual([NEWS.id, null, MAIN.id]);
    expect(choice.current()).toBe(MAIN.id);
    expect(choice.wanted(user.id)).toEqual({ tab: MAIN.id, device: MAIN.id });
    if (opened.state === "failed" || !opened.router) {
      throw new Error("The app did not open.");
    }
    expect(
      opened.state.status === "ready" && opened.state.bootstrap.workspace,
    ).toEqual({ id: MAIN.id, number: 0 });
  });

  it("leaves the refusal to a request that names its own workspace", async () => {
    const { fetcher } = fakeServer([MAIN.id]);
    const choice = createWorkspaceChoice(memoryStore(), memoryStore());
    choice.keep(user.id, MAIN.id);
    const reload = vi.fn();
    choice.subscribe(reload);
    const api = createApi(fetcher, choice.current, choice.drop);
    await expect(
      api(bootstrapRoutes.getBootstrap, { workspace: NEWS.id }),
    ).rejects.toMatchObject({ code: "error.workspace.unavailable" });
    expect(reload).not.toHaveBeenCalled();
    expect(choice.current()).toBe(MAIN.id);
  });
});

describe("no workspace yet", () => {
  const nowhere = member(inWorkspace(null));

  it("is what a member in no workspace sees on a workspace-level page", async () => {
    for (const path of ["/notes/list", "/w/0/notes/list"]) {
      const { html } = await renderAt(path, nowhere);
      expect(html).toMatch(/<h1[^>]*>No workspace yet<\/h1>/);
      expect(html).not.toContain("All notes");
      expect(html).not.toContain("data-workspace-switcher");
    }
    const arabic = await renderAt("/notes/list", nowhere, { locale: "ar" });
    expect(arabic.html).toMatch(/<h1[^>]*>لا مساحة عمل بعد<\/h1>/);
  });

  it("leaves the organization's pages working", async () => {
    const home = await renderAt("/", nowhere);
    expect(home.html).toMatch(/<h1[^>]*>Home<\/h1>/);
    // A module's entry has no workspace to open.
    expect(home.html).toContain('href="/notes/list"');
    const profile = await renderAt("/account/profile", nowhere);
    expect(profile.html).not.toContain("No workspace yet");
  });
});

describe("workspace numbers in addresses", () => {
  const inNews = member(inWorkspace(NEWS, SEVERAL));

  it("puts the workspace's number in module pages' addresses", async () => {
    const { router, html } = await renderAt("/w/1/notes/list", inNews);
    expect(router.state.location.pathname).toBe("/w/1/notes/list");
    expect(router.state.matches.at(-1)?.routeId).toBe(
      "/w/$workspace/notes/list",
    );
    expect(html).toContain("All notes");
    expect(html).toContain('href="/w/1/notes/list"');
  });

  // The router follows a redirect only in a browser, so the steps that
  // lead from one address to another are asked directly.
  const context = (
    current: VisibleWorkspace | null,
    switchWorkspace?: (id: string) => void,
  ) => ({
    workspaces: current ? SEVERAL : [],
    ...(current ? { workspace: current } : {}),
    ...(switchWorkspace ? { switchWorkspace } : {}),
  });
  const at = (href: string) => {
    const [pathname = "", search = ""] = href.split("?");
    return {
      href,
      pathname,
      searchStr: search ? `?${search}` : "",
      hash: "",
    };
  };
  /** Where a step sends the person, or null when it lets the page load. */
  const leadsTo = (step: () => unknown): string | null => {
    try {
      step();
      return null;
    } catch (error) {
      if (!isRedirect(error)) throw error;
      return error.options.href ?? null;
    }
  };

  it("leads an address without a workspace to the current one", () => {
    const into = (current: VisibleWorkspace | null) =>
      leadsTo(() =>
        intoWorkspace({
          context: context(current),
          location: at("/notes/list?note=n7"),
        }),
      );
    expect(into(NEWS)).toBe("/w/1/notes/list?note=n7");
    // A member in no workspace stays, and is told so.
    expect(into(null)).toBeNull();
  });

  it("gives way to the current workspace for a number that is not the person's", () => {
    const switchWorkspace = vi.fn();
    for (const number of ["3", "9"]) {
      const href = leadsTo(() =>
        enterWorkspace({
          context: context(NEWS, switchWorkspace),
          params: { workspace: number },
          location: at(`/w/${number}/notes/list?note=n7`),
        }),
      );
      expect(href).toBe("/w/1/notes/list?note=n7");
    }
    expect(switchWorkspace).not.toHaveBeenCalled();
    // The current workspace's own pages load.
    expect(
      enterWorkspace({
        context: context(NEWS, switchWorkspace),
        params: { workspace: "1" },
        location: at("/w/1/notes/list"),
      }),
    ).toBeUndefined();
  });

  it("switches to another of the person's workspaces that the address names", () => {
    // As Back after a switch, or a link into the other workspace.
    const switchWorkspace = vi.fn();
    const waiting = enterWorkspace({
      context: context(NEWS, switchWorkspace),
      params: { workspace: "2" },
      location: at("/w/2/notes/list"),
    });
    expect(switchWorkspace).toHaveBeenCalledWith(SPORT.id);
    // The page waits for the app built anew for that workspace.
    expect(waiting).toBeInstanceOf(Promise);
  });

  it("sends /w/<number> with nothing after it to Home", async () => {
    const { router } = await renderAt("/", inNews);
    for (const path of ["/w/1", "/w/1/"]) {
      const matched = router.matchRoutes(path).at(-1)?.routeId;
      expect(matched).toBe("/w/$workspace/");
    }
    expect(leadsTo(toHome)).toBe("/");
  });

  it("lets a member in no workspace see the notice at any number", () => {
    expect(
      enterWorkspace({
        context: context(null),
        params: { workspace: "0" },
        location: at("/w/0/notes/list"),
      }),
    ).toBeUndefined();
  });

  it("keeps the kind of page when switching, and leaves the organization's pages", () => {
    expect(pathInWorkspace("/w/1/notes/list", 2)).toBe("/w/2/notes/list");
    expect(pathInWorkspace("/w/1", 0)).toBe("/w/0");
    expect(pathInWorkspace("/items", 2)).toBe("/items");
    expect(pathInWorkspace("/inbox", 2)).toBe("/inbox");
    expect(workspaceNumberIn("/w/12/notes")).toBe(12);
    expect(workspaceNumberIn("/wide/12")).toBeUndefined();
    expect(workspacePath("/notes/list", { number: 2 })).toBe("/w/2/notes/list");
    expect(workspacePath("/notes/list", undefined)).toBe("/notes/list");
    // A record of one workspace is not in another: its list is opened.
    const navigation = [{ moduleId: "notes", path: "/w/1/notes/list" }];
    expect(switchedPath("/w/1/notes/list", 2, navigation)).toBe(
      "/w/2/notes/list",
    );
    expect(switchedPath("/w/1/notes/list/abc", 2, navigation)).toBe(
      "/w/2/notes/list",
    );
    expect(switchedPath("/w/1/notes/abc", 2, navigation)).toBe(
      "/w/2/notes/list",
    );
    expect(switchedPath("/w/1/billing/x", 2, navigation)).toBe(
      "/w/2/billing/x",
    );
  });
});
