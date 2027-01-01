// The inbox in the web app (#92): the bottom bar, the unread count, the
// types the app knows, opening a notification, and the inbox and settings
// pages. No browser is needed: the router loads routes in memory against a
// made-up API, React renders to a string, and the count is given its own
// window, document and timers.
import { readFileSync } from "node:fs";
import {
  type Bootstrap,
  ITEM_PERMISSIONS,
  type Locale,
  type Notification,
  type NotificationRule,
  accountRoutes,
  notificationRoutes,
} from "@mediaapp/shared";
import { webModuleMessageProblems } from "@mediaapp/ui";
import { createMemoryHistory } from "@tanstack/react-router";
import { renderToString } from "react-dom/server";
import type { Api } from "./api.ts";
import { App } from "./app.tsx";
import billing from "./fixtures/billing/index.ts";
import notes from "./fixtures/notes/index.ts";
import { createI18n, loadModuleMessages } from "./i18n.ts";
import { installed as appModules } from "./modules.ts";
import type { NavigationItem } from "./navigation.ts";
import {
  countLabel,
  createUnreadCount,
  UNREAD_EVERY_MS,
} from "./notifications/count.ts";
import {
  groupByDay,
  groupByObject,
  loadNotifications,
  openNotifications,
  withNextPage,
  withReadAll,
} from "./notifications/data.ts";
import {
  notificationKindsFor,
  notificationLink,
  shownNotifications,
} from "./notifications/kinds.ts";
import { CountBadge } from "./notifications/parts.tsx";
import {
  ARCHIVED,
  MAIN,
  NEWS,
  SPORT,
  inWorkspace,
} from "./fixtures/workspaces.ts";
import { notificationDestination } from "./notifications/workspace.ts";
import { createAppRouter } from "./router.tsx";
import { shellDestinations } from "./shell/bottom-bar.tsx";

const installed = [notes, billing];

const ME = "0198f2c4-7b8e-7a51-9b3c-2f4d6e8a0c10";
const OTHER = "0198f2c4-7b8e-7a51-9b3c-2f4d6e8a0c11";
/** Someone who caused a notification and has left the organization since. */
const GONE = "0198f2c4-7b8e-7a51-9b3c-2f4d6e8a0c13";

const member: Bootstrap = {
  orgId: "0198f2c4-7b8e-7a51-9b3c-2f4d6e8a0c12",
  orgName: "Northern Studio",
  role: "member",
  primaryOwner: false,
  modules: ["notes"],
  permissions: [ITEM_PERMISSIONS.read],
  emailSettings: false,
  workspaces: [],
  workspace: null,
  manageMembersIn: [],
  leadsTeam: false,
  severalWorkspaces: false,
};

const id = (n: number) =>
  `0198f2c4-7b8e-7a51-9b3c-2f4d6e8a0f${String(n).padStart(2, "0")}`;

/** A notification, made up. */
function notificationOf(
  n: number,
  fields: Partial<Notification> = {},
): Notification {
  return {
    id: id(n),
    type: "notes.note_shared",
    moduleId: "notes",
    actorId: OTHER,
    params: { title: `Note ${n}` },
    target: { route: "note", params: { noteId: `n${n}` } },
    groupKey: `note-${n}`,
    workspace: null,
    workspaceHidden: false,
    createdAt: "2026-12-12T09:00:00.000Z",
    readAt: null,
    ...fields,
  };
}

const kinds = notificationKindsFor(installed, member);

describe("the bottom bar", () => {
  const entry = (n: number): NavigationItem => ({
    moduleId: "notes",
    key: `notes.nav.entry${n}`,
    path: `/notes/${n}`,
  });

  it("is Home, Items and Inbox, whatever modules are on", async () => {
    const i18n = await createI18n("en", installed);
    for (const navigation of [[], [entry(1)], [1, 2, 3, 4, 5].map(entry)]) {
      const { bar, rest } = shellDestinations({
        t: i18n.t,
        items: true,
        navigation,
        role: "member",
        settings: [],
        unreadCount: 3,
      });
      expect(bar.map((destination) => destination.key)).toEqual([
        "home",
        "items",
        "inbox",
      ]);
      // The modules' entries are in "More", in their order.
      expect(rest.map((destination) => destination.key)).toEqual([
        ...navigation.map((item) => item.key),
        "profile",
      ]);
    }
  });

  it("has no Items entry without the permission to read items", async () => {
    const i18n = await createI18n("en", installed);
    const { bar } = shellDestinations({
      t: i18n.t,
      items: false,
      navigation: [entry(1)],
      role: "owner",
      settings: [],
      unreadCount: null,
    });
    expect(bar.map((destination) => destination.key)).toEqual([
      "home",
      "inbox",
    ]);
  });

  it("names the Inbox entry with its unread count", async () => {
    const i18n = await createI18n("en", installed);
    const inbox = (unreadCount: number | null) =>
      shellDestinations({
        t: i18n.t,
        items: true,
        navigation: [],
        role: "member",
        settings: [],
        unreadCount,
      }).bar.find((destination) => destination.key === "inbox");
    expect(inbox(4)?.name).toBe("Inbox, 4 unread");
    expect(inbox(0)?.name).toBeUndefined();
    expect(inbox(null)?.label).toBe("Inbox");
  });

  it("puts the settings in More for whoever is shown them", async () => {
    const i18n = await createI18n("ar", installed);
    const { rest } = shellDestinations({
      t: i18n.t,
      items: true,
      navigation: [],
      role: "admin",
      settings: [{ to: "/settings/organization", label: "" }],
      unreadCount: null,
    });
    expect(rest.map((destination) => destination.label)).toEqual([
      "الملف الشخصي",
      "الإعدادات",
    ]);
  });
});

/** Each type's module, name, and rules for the inbox and email. */
const TYPES: [string, string, NotificationRule, NotificationRule][] = [
  ["notes", "note_shared", "on", "required"],
  ["notes", "note_due", "optional", "off"],
  ...[
    "step_given",
    "item_returned",
    "team_waiting",
    "needs_manager",
    "step_failed",
    "step_taken",
    "ended",
  ].map((type): (typeof TYPES)[number] => [
    "core",
    `workflow_${type}`,
    "on",
    "optional",
  ]),
  // A type the web app has no words for is not offered.
  ["notes", "note_archived", "on", "on"],
];

/** The table of `TYPES`; `pager` adds a channel the app has no name for. */
const tableOf = <Cell,>(
  pager: boolean,
  field: string,
  cell: (rule: NotificationRule) => Cell,
) => ({
  channels: ["inbox", "email", ...(pager ? ["pager"] : [])],
  types: TYPES.map(([moduleId, name, inbox, email]) => ({
    type: `${moduleId}.${name}`,
    moduleId,
    [field]: {
      inbox: cell(inbox),
      email: cell(email),
      ...(pager ? { pager: cell("optional") } : {}),
    },
  })),
});

/** A made-up server for the notification routes. */
function fakeApi(
  notifications: Notification[],
  calls: unknown[][] = [],
  pager = false,
  emailConfigured = true,
): Api {
  return (async (route: unknown, input?: unknown) => {
    calls.push([route, input]);
    if (route === notificationRoutes.listNotifications) {
      const filter = (input as { query?: { filter?: string } })?.query?.filter;
      return {
        notifications:
          filter === "unread"
            ? notifications.filter((n) => n.readAt === null)
            : notifications,
        nextCursor: null,
      };
    }
    if (route === notificationRoutes.countUnread) return { count: 2 };
    if (route === notificationRoutes.markRead) return { count: 1 };
    if (route === notificationRoutes.listNotificationTypes) {
      return {
        ...tableOf(pager, "settings", (rule) => ({
          enabled: rule === "on" || rule === "required",
          fixed: rule === "required" || rule === "off",
        })),
        emailFrequency: "each",
        emailConfigured,
      };
    }
    if (route === notificationRoutes.listNotificationRules) {
      return {
        ...tableOf(pager, "rules", (rule) => rule),
        emailConfigured,
        summaries: { hour: 8, timeZone: "Asia/Riyadh", weekday: 1 },
      };
    }
    if (route === notificationRoutes.listMutes) {
      return {
        mutes: [
          { groupKey: "note-1", createdAt: "2026-12-11T09:00:00.000Z" },
          { groupKey: "gone", createdAt: "2026-12-10T09:00:00.000Z" },
        ],
      };
    }
    if (route === accountRoutes.listMemberNames) {
      return { members: [{ userId: OTHER, name: "Zainab Mostafavi" }] };
    }
    throw new Error("no such route in the test");
  }) as Api;
}

async function renderAt(
  path: string,
  options: {
    bootstrap?: Bootstrap;
    locale?: Locale;
    notifications?: Notification[];
    calls?: unknown[][];
    /** Whether the server names a third channel. */
    pager?: boolean;
    /** Whether the install can send email; it can unless told otherwise. */
    emailConfigured?: boolean;
  } = {},
) {
  const bootstrap = options.bootstrap ?? member;
  const i18n = await createI18n(options.locale ?? "en", installed);
  await loadModuleMessages(i18n, bootstrap.modules);
  const router = createAppRouter({
    modules: installed,
    bootstrap,
    user: { id: ME, name: "Sara", email: "sara@example.test" },
    api: fakeApi(
      options.notifications ?? [],
      options.calls,
      options.pager,
      options.emailConfigured,
    ),
    history: createMemoryHistory({ initialEntries: [path] }),
  });
  await router.load();
  return renderToString(<App i18n={i18n} router={router} />);
}

/** The page without the marks that set written text apart (FSI and PDI). */
const plain = (html: string) => html.replace(/[\u2068\u2069]/g, "");

describe("the Home page", () => {
  it("lists the enabled modules' entries", async () => {
    const html = await renderAt("/", {
      bootstrap: { ...member, ...inWorkspace(MAIN) },
    });
    const main = /<main[^>]*>.*<\/main>/s.exec(html)?.[0] ?? "";
    expect(main).toContain('href="/w/0/notes/list"');
    expect(main).toContain(">Notes<");
    expect(main).not.toContain("/billing");
  });
});

describe("the unread count", () => {
  it("shows nothing at 0 and 99+ above 99", () => {
    expect(countLabel(null)).toBe("");
    expect(countLabel(0)).toBe("");
    expect(countLabel(1)).toBe("1");
    expect(countLabel(99)).toBe("99");
    expect(countLabel(100)).toBe("99+");
    expect(renderToString(<CountBadge count={0} />)).toBe("");
    expect(renderToString(<CountBadge count={null} />)).toBe("");
    expect(renderToString(<CountBadge count={250} />)).toMatch(
      /<span aria-hidden="true" dir="ltr"[^>]*>99\+<\/span>/,
    );
  });

  it("asks again when the tab regains focus or is shown again", async () => {
    const win = new EventTarget();
    const doc = Object.assign(new EventTarget(), {
      visibilityState: "visible",
    });
    const intervals: { run: () => void; ms: number }[] = [];
    const cleared: unknown[] = [];
    let answers = 0;
    const load = vi.fn(async () => ++answers);
    const count = createUnreadCount({
      load,
      window: win,
      document: doc,
      timers: {
        setInterval: (run, ms) => intervals.push({ run, ms }),
        clearInterval: (handle) => cleared.push(handle),
      },
    });
    const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
    const listener = vi.fn();
    // Nothing is asked while no one shows the count.
    expect(load).toHaveBeenCalledTimes(0);
    const stop = count.subscribe(listener);
    await settle();
    expect(load).toHaveBeenCalledTimes(1);
    expect(count.get()).toBe(1);
    expect(listener).toHaveBeenCalledTimes(1);

    win.dispatchEvent(new Event("focus"));
    await settle();
    expect(load).toHaveBeenCalledTimes(2);
    expect(count.get()).toBe(2);

    // Hidden, the tab asks nothing; shown again, it asks.
    doc.visibilityState = "hidden";
    doc.dispatchEvent(new Event("visibilitychange"));
    intervals[0]?.run();
    await settle();
    expect(load).toHaveBeenCalledTimes(2);
    doc.visibilityState = "visible";
    doc.dispatchEvent(new Event("visibilitychange"));
    await settle();
    expect(load).toHaveBeenCalledTimes(3);

    // Every 60 seconds while shown.
    expect(intervals).toHaveLength(1);
    expect(intervals[0]?.ms).toBe(UNREAD_EVERY_MS);
    expect(UNREAD_EVERY_MS).toBe(60_000);
    intervals[0]?.run();
    await settle();
    expect(load).toHaveBeenCalledTimes(4);

    stop();
    expect(cleared).toEqual([1]);
    win.dispatchEvent(new Event("focus"));
    await settle();
    expect(load).toHaveBeenCalledTimes(4);
  });

  it("keeps the last count when one does not arrive", async () => {
    let fail = false;
    const count = createUnreadCount({
      load: async () => {
        if (fail) throw new Error("offline");
        return 5;
      },
      window: new EventTarget(),
      timers: { setInterval: () => 0, clearInterval: () => {} },
    });
    const stop = count.subscribe(() => {});
    await count.refresh();
    expect(count.get()).toBe(5);
    fail = true;
    await count.refresh();
    expect(count.get()).toBe(5);
    stop();
  });
});

describe("notification types", () => {
  it("shows only types the enabled modules' web manifests declare", () => {
    const shown = shownNotifications(kinds, [
      notificationOf(1),
      // Not declared by the notes web manifest.
      notificationOf(2, { type: "notes.note_archived" }),
      // The billing module is off.
      notificationOf(3, { type: "billing.invoice_paid", moduleId: "billing" }),
      // A module the app does not have.
      notificationOf(4, { type: "studio.task_assigned", moduleId: "studio" }),
      // A type that claims another module's name.
      notificationOf(5, { type: "notes.note_shared", moduleId: "billing" }),
    ]);
    expect(shown.map((n) => n.id)).toEqual([id(1)]);
  });

  it("shows an unknown type on the inbox page with one generic line", async () => {
    const html = await renderAt("/inbox", {
      notifications: [
        notificationOf(1, { params: { title: "Lighting plan" } }),
        notificationOf(2, {
          type: "notes.note_archived",
          params: { title: "Hidden plan" },
        }),
      ],
    });
    expect(plain(html)).toContain(
      "Zainab Mostafavi shared the note “Lighting plan” with you",
    );
    // What someone wrote keeps its own direction in the line.
    expect(html).toContain("\u2068Lighting plan\u2069");
    // The row is there, so the unread count matches what the inbox shows,
    // but the app has no words for it: its parameters are not shown.
    expect(plain(html)).toContain(">There is news in Northern Studio<");
    expect(html).not.toContain("Hidden plan");
    expect(html).not.toContain("note_archived");
  });

  it("shows the generic line in Arabic too", async () => {
    const html = await renderAt("/inbox", {
      locale: "ar",
      notifications: [
        notificationOf(2, {
          type: "studio.task_assigned",
          moduleId: "studio",
        }),
      ],
    });
    expect(plain(html)).toContain(">هناك جديد في Northern Studio<");
  });

  it("keeps every row the server sends in a page, whatever its type", async () => {
    const page = {
      notifications: [
        notificationOf(1),
        notificationOf(2, { type: "notes.note_archived" }),
        notificationOf(3, { type: "studio.task_assigned", moduleId: "studio" }),
      ],
      nextCursor: null,
    };
    const api = (() => Promise.resolve(page)) as unknown as Api;
    const loaded = await loadNotifications(api, "unread");
    expect(loaded.notifications.map((n) => n.id)).toEqual([
      id(1),
      id(2),
      id(3),
    ]);
  });

  it("names the actor for every role, in Arabic too", async () => {
    for (const role of ["member", "admin", "owner"] as const) {
      const html = await renderAt("/inbox", {
        bootstrap: { ...member, role },
        locale: "ar",
        notifications: [
          notificationOf(1, { params: { title: "خطة الإضاءة" } }),
        ],
      });
      expect(plain(html)).toContain(
        "شارك Zainab Mostafavi معك الملاحظة «خطة الإضاءة»",
      );
      expect(html).toContain(">الإشعارات<");
    }
  });

  it("calls someone who is no longer a member a member", async () => {
    const notifications = [
      notificationOf(1, { actorId: GONE, params: { title: "Lighting plan" } }),
    ];
    expect(plain(await renderAt("/inbox", { notifications }))).toContain(
      "A member shared the note “Lighting plan” with you",
    );
    expect(
      plain(await renderAt("/inbox", { locale: "ar", notifications })),
    ).toContain("شارك عضو معك الملاحظة «Lighting plan»");
  });

  it("links within the app only", () => {
    expect(notificationLink(kinds, notificationOf(7))).toBe(
      "/notes/list?note=n7",
    );
    expect(
      notificationLink(kinds, notificationOf(8, { type: "notes.note_due" })),
    ).toBe("/notes/list");
    const away = notificationKindsFor(
      [
        {
          ...notes,
          notifications: {
            note_shared: {
              ...notes.notifications.note_shared,
              to: () => "//elsewhere.example/",
            },
            note_due: {
              ...notes.notifications.note_due,
              to: () => {
                throw new Error("no note id");
              },
            },
          },
        },
      ],
      member,
    );
    expect(notificationLink(away, notificationOf(9))).toBeNull();
    expect(
      notificationLink(away, notificationOf(9, { type: "notes.note_due" })),
    ).toBeNull();
  });
});

describe("core's own notifications", () => {
  // The sentences the server's rendering is held to as well
  // (`notification-render.test.ts` of the API).
  const samples = JSON.parse(
    readFileSync(
      new URL(
        "../../../packages/shared/src/notifications/samples.json",
        import.meta.url,
      ),
      "utf8",
    ),
  ) as ({ type: string; params: Notification["params"] } & Record<
    Locale,
    string
  >)[];
  const all = samples.map(({ type, params }, index) =>
    notificationOf(index + 1, {
      type: `core.${type}`,
      moduleId: "core",
      params,
      target:
        "item" in params ? { route: "item", params: { itemId: id(90) } } : null,
    }),
  );
  const noted = samples.filter(({ params }) => "note" in params).length;

  for (const locale of ["en", "ar"] as const) {
    it(`say each what the server says, with the note as plain text (${locale})`, async () => {
      const html = plain(
        await renderAt("/inbox", { locale, notifications: all }),
      );
      for (const sample of samples) {
        expect(html).toContain(`>${sample[locale]}<`);
      }
      // Under the line, so that a long title does not hide it.
      expect(html.match(/data-slot="note"/g)).toHaveLength(noted);
      expect(
        html.match(/>The &lt;b&gt;sound&lt;\/b&gt; is low<\/bdi>/g),
      ).toHaveLength(noted);
    });
  }

  it("name the item in one this version of the app does not know", async () => {
    const html = await renderAt("/inbox", {
      notifications: [
        notificationOf(1, {
          type: "core.workflow_moved",
          moduleId: "core",
          params: { item: "Lighting plan" },
        }),
      ],
    });
    expect(plain(html)).toContain(">There is news about “Lighting plan”<");
    expect(html).not.toContain("workflow_moved");
  });

  it("shows no note of a module's, whose line says what it needs", async () => {
    const html = await renderAt("/inbox", {
      notifications: [
        notificationOf(1, { params: { title: "Plan", note: "Low" } }),
      ],
    });
    expect(html).not.toContain('data-slot="note"');
  });

  it("open the item, and nothing without one", () => {
    for (const one of all.filter(({ target }) => target !== null)) {
      expect(notificationLink(kinds, one)).toBe(`/items/${id(90)}`);
      expect(notificationLink(kinds, { ...one, target: null })).toBeNull();
    }
  });
});

describe("opening a notification", () => {
  it("marks it read and goes to its link", async () => {
    const calls: unknown[][] = [];
    const api = fakeApi([], calls);
    const go = vi.fn();
    const onRead = vi.fn();
    const unread = notificationOf(1);
    const read = notificationOf(2, { readAt: "2026-12-12T10:00:00.000Z" });
    await openNotifications({
      api,
      notifications: [unread, read],
      link: notificationLink(kinds, unread),
      go,
      onRead,
    });
    expect(go).toHaveBeenCalledWith("/notes/list?note=n1");
    expect(calls).toEqual([
      [notificationRoutes.markRead, { body: { ids: [id(1)], read: true } }],
    ]);
    expect(onRead).toHaveBeenCalledWith([id(1)]);
  });

  it("goes even when marking it read fails, and asks nothing for a read one", async () => {
    const go = vi.fn();
    const failing = (async () => {
      throw new Error("offline");
    }) as unknown as Api;
    await openNotifications({
      api: failing,
      notifications: [notificationOf(1)],
      link: "/notes/list",
      go,
    });
    expect(go).toHaveBeenCalledWith("/notes/list");
    const calls: unknown[][] = [];
    await openNotifications({
      api: fakeApi([], calls),
      notifications: [notificationOf(2, { readAt: "2026-12-12T10:00:00Z" })],
      link: null,
      go,
    });
    expect(calls).toEqual([]);
    expect(go).toHaveBeenCalledTimes(1);
  });
});

describe("the workspace a notification is about", () => {
  const several = { ...member, ...inWorkspace(MAIN, [MAIN, NEWS, SPORT]) };
  const fromNews = notificationOf(1, {
    params: { title: "Lighting plan" },
    workspace: { number: 1, key: null, name: "Evening News" },
  });
  const hidden = notificationOf(2, {
    params: { title: "Rota" },
    workspace: null,
    workspaceHidden: true,
  });
  /** The workspace labels on the page, in order. */
  const places = (html: string) =>
    [...html.matchAll(/<bdi dir="auto" data-slot="workspace">([^<]*)</g)].map(
      (found) => found[1],
    );

  it("names it with several workspaces, and says Another workspace for one the viewer cannot open", async () => {
    const notifications = [fromNews, hidden];
    const html = await renderAt("/inbox", {
      bootstrap: several,
      notifications,
    });
    expect(places(html)).toEqual(["Evening News", "Another workspace"]);
    // Opening it switches first: the link is in that workspace.
    expect(html).toContain('href="/w/1/notes/list?note=n1"');
    // One the viewer cannot open leads where it did, with no switch.
    expect(html).toContain('href="/notes/list?note=n2"');
    const arabic = await renderAt("/inbox", {
      bootstrap: several,
      notifications,
      locale: "ar",
    });
    expect(places(arabic)).toEqual(["Evening News", "مساحة عمل أخرى"]);
  });

  it("draws nothing while the viewer can open one workspace", async () => {
    const html = await renderAt("/inbox", {
      bootstrap: { ...member, ...inWorkspace(MAIN) },
      notifications: [
        notificationOf(1, {
          workspace: { number: 0, key: "default", name: null },
        }),
      ],
    });
    expect(places(html)).toEqual([]);
  });

  it("leads into the workspace it is about, switching first", () => {
    const workspaces = [MAIN, NEWS, SPORT, ARCHIVED];
    const about = (number: number) => ({
      moduleId: "notes",
      workspace: { number, key: null, name: null },
      workspaceHidden: false,
    });
    const from = (number: number, link: string | null) =>
      notificationDestination({
        link,
        notification: about(number),
        workspaces,
        current: MAIN,
      });
    // A module's page: the workspace's number goes in the address.
    expect(from(2, "/notes/list?note=n1")).toEqual({
      link: "/w/2/notes/list?note=n1",
    });
    expect(from(2, "/notes")).toEqual({ link: "/w/2/notes" });
    expect(from(2, "/w/1/notes/list")).toEqual({ link: "/w/2/notes/list" });
    expect(from(0, "/notes/list")).toEqual({ link: "/w/0/notes/list" });
    // Another page: switched to first, unless it is the current one.
    expect(from(2, "/items/i1")).toEqual({
      link: "/items/i1",
      switchTo: SPORT.id,
    });
    expect(from(0, "/items/i1")).toEqual({ link: "/items/i1" });
    // `/notesy` is not under `/notes`.
    expect(from(2, "/notesy")).toEqual({ link: "/notesy", switchTo: SPORT.id });
    // Archived or not the viewer's: no switch.
    expect(from(3, "/notes/list")).toEqual({ link: "/notes/list" });
    expect(from(9, "/notes/list")).toEqual({ link: "/notes/list" });
    expect(from(2, null)).toEqual({ link: null });
    // Hidden: no switch, whatever the link.
    expect(
      notificationDestination({
        link: "/notes/list",
        notification: {
          moduleId: "notes",
          workspace: null,
          workspaceHidden: true,
        },
        workspaces,
        current: MAIN,
      }),
    ).toEqual({ link: "/notes/list" });
  });
});

describe("grouping", () => {
  it("groups the panel by object, at the place of the newest", () => {
    const groups = groupByObject([
      notificationOf(1, { groupKey: "a" }),
      notificationOf(2, { groupKey: "b", readAt: "2026-12-12T10:00:00Z" }),
      notificationOf(3, { groupKey: "a", readAt: "2026-12-12T10:00:00Z" }),
      notificationOf(4, { groupKey: null }),
      notificationOf(5, { groupKey: null }),
      // Another module's object with the same key is another object.
      notificationOf(6, {
        groupKey: "a",
        type: "billing.invoice_paid",
        moduleId: "billing",
      }),
    ]);
    expect(
      groups.map((group) => [
        group.notifications.map((n) => n.id),
        group.unread,
      ]),
    ).toEqual([
      [[id(1), id(3)], true],
      [[id(2)], false],
      [[id(4)], true],
      [[id(5)], true],
      [[id(6)], true],
    ]);
  });

  it("groups the page by local day", () => {
    const at = (day: number, hour: number) =>
      new Date(2026, 11, day, hour).toISOString();
    const days = groupByDay([
      notificationOf(1, { createdAt: at(12, 18) }),
      notificationOf(2, { createdAt: at(12, 1) }),
      notificationOf(3, { createdAt: at(11, 23) }),
    ]);
    expect(days.map((day) => day.notifications.map((n) => n.id))).toEqual([
      [id(1), id(2)],
      [id(3)],
    ]);
  });
});

describe("answers that come late", () => {
  const data = (...notifications: Notification[]) => ({
    notifications,
    nextCursor: null,
    people: new Map<string, string>(),
  });
  const at = "2026-12-12T10:00:00.000Z";

  it("shows the panel read after Mark all only for loads asked before it", () => {
    const answer = data(
      notificationOf(1),
      notificationOf(2, { createdAt: "2026-12-12T11:00:00.000Z" }),
    );
    // No Mark all: the answer as it came.
    expect(withReadAll(answer, 3, null)).toBe(answer);
    // Asked before Mark all went through: what came before it is read.
    expect(
      withReadAll(answer, 3, { at, through: 3 }).notifications.map(
        (n) => n.readAt,
      ),
    ).toEqual([at, null]);
    // Asked after: the server's answer is trusted, unread again included.
    expect(withReadAll(answer, 4, { at, through: 3 })).toBe(answer);
  });

  it("drops a next page asked for under another first page", () => {
    const first = data(notificationOf(1));
    const state = {
      of: first,
      more: [notificationOf(2)],
      cursor: "c1",
      muted: new Set<string>(),
    };
    const page = { notifications: [notificationOf(3)], nextCursor: "c2" };
    expect(withNextPage(state, first, page)).toEqual({
      ...state,
      more: [notificationOf(2), notificationOf(3)],
      cursor: "c2",
    });
    // The filter changed while it was on its way: the new list stays.
    const unread = { ...state, of: data(notificationOf(4)), more: [] };
    expect(withNextPage(unread, first, page)).toBe(unread);
  });
});

describe("the notification settings", () => {
  it("lists the known types by module, with a switch per channel, and the mutes", async () => {
    const html = await renderAt("/account/notifications", {
      notifications: [
        notificationOf(1, { params: { title: "Lighting plan" } }),
      ],
    });
    expect(html).toContain(">Notification settings<");
    expect(html).toMatch(/<th[^>]* scope="rowgroup"[^>]*>Notes<\/th>/);
    expect(html).toContain(">A note is shared with me<");
    expect(html).toContain(">A note of mine is due<");
    expect(html).not.toContain("note_archived");
    expect(html).toMatch(/<th[^>]* scope="rowgroup"[^>]*>General<\/th>/);
    for (const label of [
      "A workflow step is yours",
      "An item came back to you in its workflow",
      "A workflow step waits for your team",
      "A workflow step waits for a manager to choose who does it",
      "A workflow step failed, and waits for a manager",
      "A workflow step was taken from you",
      "The workflow of an item you created ended",
    ]) {
      expect(html).toContain(`>${label}<`);
    }
    expect(columns(html)).toEqual(["Notification", "Inbox", "Email"]);
    expect(html.match(/data-slot="switch"/g)).toHaveLength(18);
    // A mute is named by the latest notification about it.
    expect(plain(html)).toContain(
      "Zainab Mostafavi shared the note “Lighting plan” with you",
    );
    expect(html).toContain(">Something you are no longer notified about<");
    expect(html.match(/>Remove</g)).toHaveLength(2);
  });

  /** The switch of one type in one channel, by its name. */
  const switchOf = (html: string, name: string) =>
    [...html.matchAll(/<(?:span|button)[^>]*data-slot="switch"[^>]*>/g)]
      .map(([tag]) => tag)
      .find((tag) => tag.includes(`aria-label="${name}"`)) ?? "";
  /** What describes a control, by the id it names. */
  const reasonOf = (html: string, tag: string) => {
    const described = /aria-describedby="([^"]+)"/.exec(tag)?.[1];
    return described === undefined
      ? null
      : new RegExp(`<p id="${described}"[^>]*>([^<]*)</p>`).exec(html)?.[1];
  };

  for (const { locale, shared, due, on, off } of [
    {
      locale: "en" as const,
      shared: [
        "A note is shared with me, Inbox",
        "A note is shared with me, Email",
      ],
      due: ["A note of mine is due, Inbox", "A note of mine is due, Email"],
      on: "Always on. Your organization decided this.",
      off: "Always off. Your organization decided this.",
    },
    {
      locale: "ar" as const,
      shared: [
        "مشاركة ملاحظة معي، صفحة الإشعارات",
        "مشاركة ملاحظة معي، البريد الإلكتروني",
      ],
      due: [
        "حلول موعد ملاحظة لي، صفحة الإشعارات",
        "حلول موعد ملاحظة لي، البريد الإلكتروني",
      ],
      on: "يعمل دائمًا. قررت مؤسستك ذلك.",
      off: "متوقف دائمًا. قررت مؤسستك ذلك.",
    },
  ]) {
    it(`show what the organization decided as fixed, with a line, in ${locale}`, async () => {
      const html = plain(await renderAt("/account/notifications", { locale }));
      const state = (name: string) => {
        const tag = switchOf(html, name);
        return {
          on: /aria-checked="(true|false)"/.exec(tag)?.[1],
          fixed: tag.includes('aria-readonly="true"'),
          reason: reasonOf(html, tag),
        };
      };
      expect([...shared, ...due].map(state)).toEqual([
        { on: "true", fixed: false, reason: null },
        { on: "true", fixed: true, reason: on },
        { on: "false", fixed: false, reason: null },
        { on: "false", fixed: true, reason: off },
      ]);
      expect(html.match(/aria-readonly="true"/g)).toHaveLength(2);
    });
  }

  it("offer one for each and both summaries", async () => {
    const html = await renderAt("/account/notifications");
    expect(html).toContain(">How email reaches you<");
    const options = [
      ...html.matchAll(
        /<[^>]*data-slot="segmented-control-item"[^>]*>([^<]*)/g,
      ),
    ].map(([tag, label]) => [
      label,
      tag.includes('aria-checked="true"'),
      tag.includes('aria-disabled="true"'),
    ]);
    expect(options).toEqual([
      ["An email for each", true, false],
      ["One summary a day", false, false],
      ["One summary a week", false, false],
    ]);
  });

  it("have a column for a channel that is added", async () => {
    const html = await renderAt("/account/notifications", { pager: true });
    // The app has no name for it, so it is shown by its id.
    expect(columns(html)).toEqual(["Notification", "Inbox", "Email", "pager"]);
    expect(html.match(/data-slot="switch"/g)).toHaveLength(27);
    expect(switchOf(plain(html), "A note is shared with me, pager")).not.toBe(
      "",
    );
  });
});

describe("an install without email", () => {
  const admin: Bootstrap = { ...member, role: "admin" };
  for (const [locale, line] of [
    ["en", "Email is not set up for this install"],
    ["ar", "البريد الإلكتروني غير مُعَدّ في هذه النسخة"],
  ] as const) {
    it(`is said on both settings pages, and only there and then, in ${locale}`, async () => {
      for (const path of ["/account/notifications", "/settings/notifications"])
        for (const emailConfigured of [true, false]) {
          const html = await renderAt(path, {
            bootstrap: admin,
            locale,
            emailConfigured,
          });
          expect(html.includes(line)).toBe(!emailConfigured);
        }
    });
  }
});

/** The headings of the table's columns. */
const columns = (html: string) =>
  [...html.matchAll(/<th[^>]* scope="col"[^>]*>([^<]*)<\/th>/g)].map(
    ([, name]) => name,
  );

describe("the organization's notification rules", () => {
  const admin: Bootstrap = { ...member, role: "admin" };
  const PATH = "/settings/notifications";
  /** What each control says: its type, its channel and its value. */
  const controls = (html: string) =>
    [
      ...plain(html).matchAll(
        /<button[^>]*data-choice="notification-rule"[^>]*>/g,
      ),
    ].map(([tag]) => /aria-label="([^"]*)"/.exec(tag)?.[1]);

  it("are a choice of four per type and channel, for owners and admins", async () => {
    for (const role of ["owner", "admin"] as const) {
      const html = await renderAt(PATH, { bootstrap: { ...admin, role } });
      expect(html).toMatch(/<h1[^>]*>Notifications<\/h1>/);
      expect(columns(html)).toEqual(["Notification", "Inbox", "Email"]);
      expect(controls(html)).toHaveLength(18);
      expect(controls(html).slice(0, 4)).toEqual([
        "A note is shared with me, Inbox: On",
        "A note is shared with me, Email: Required",
        "A note of mine is due, Inbox: Optional",
        "A note of mine is due, Email: Off",
      ]);
      expect(html).not.toContain("note_archived");
      // What each of the four means is said on the page.
      for (const rule of ["On", "Optional", "Required", "Off"]) {
        expect(html).toMatch(new RegExp(`<dt[^>]*>${rule}</dt>`));
      }
    }
  });

  it("are in Arabic too", async () => {
    const html = await renderAt(PATH, { bootstrap: admin, locale: "ar" });
    expect(columns(html)).toEqual([
      "الإشعار",
      "صفحة الإشعارات",
      "البريد الإلكتروني",
    ]);
    expect(controls(html).slice(0, 4)).toEqual([
      "مشاركة ملاحظة معي، صفحة الإشعارات: يعمل",
      "مشاركة ملاحظة معي، البريد الإلكتروني: إلزامي",
      "حلول موعد ملاحظة لي، صفحة الإشعارات: اختياري",
      "حلول موعد ملاحظة لي، البريد الإلكتروني: متوقف",
    ]);
  });

  for (const [locale, names] of [
    ["en", ["Hour: 8:00 AM", "Time zone", "Weekly summary: Monday"]],
    [
      "ar",
      ["الساعة: 8:00 ص", "المنطقة الزمنية", "يوم الملخّص الأسبوعي: الاثنين"],
    ],
  ] as const) {
    it(`come with when summaries are sent: ${locale}`, async () => {
      const html = plain(await renderAt(PATH, { bootstrap: admin, locale }));
      const [hour, zone, weekday] = names;
      for (const [hook, name] of [
        ["summary-hour", hour],
        ["summary-weekday", weekday],
      ] as const) {
        const tag = new RegExp(`<button[^>]*data-choice="${hook}"[^>]*>`).exec(
          html,
        )?.[0];
        expect(
          /aria-label="([^"]*)"/.exec(tag ?? "")?.[1]?.replaceAll(/\s/g, " "),
        ).toBe(name);
      }
      const picker = /<button[^>]*data-time-zone.*?<\/button>/.exec(html)?.[0];
      expect(picker).toContain(`>${zone}<`);
      expect(picker).toContain("Asia/Riyadh");
    });
  }

  it("have a column for a channel that is added", async () => {
    const html = await renderAt(PATH, { bootstrap: admin, pager: true });
    expect(columns(html)).toEqual(["Notification", "Inbox", "Email", "pager"]);
    expect(controls(html)).toHaveLength(27);
    expect(controls(html)[2]).toBe("A note is shared with me, pager: Optional");
  });

  it("are not found for a member, and not asked for", async () => {
    const calls: unknown[][] = [];
    const html = await renderAt(PATH, { calls });
    expect(html).toContain(">Page not found<");
    expect(calls.map(([route]) => route)).not.toContain(
      notificationRoutes.listNotificationRules,
    );
  });
});

describe("web manifests' notification messages", () => {
  it("ship in both languages", async () => {
    for (const module of [...installed, ...appModules]) {
      expect(await webModuleMessageProblems(module)).toEqual([]);
    }
  });

  it("are missed when a type has no label", async () => {
    const problems = await webModuleMessageProblems({
      ...notes,
      notifications: {
        ...notes.notifications,
        note_moved: notes.notifications.note_due,
      },
    });
    expect(problems).toEqual([
      'web module "notes" has no "notes.notifications.note_moved.label" in "en"',
      'web module "notes" has no "notes.notifications.note_moved.label" in "ar"',
    ]);
  });
});
