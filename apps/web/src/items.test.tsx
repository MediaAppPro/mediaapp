// The items pages (#91, section 5): module panels on the item page, the
// filters of the list, the actions a role may take, and a refusal that names
// an item. No browser is needed: the router loads routes in memory against
// a made-up API, and React renders to a string.
import {
  type Bootstrap,
  ITEM_PERMISSIONS,
  type Item,
  type ItemListEntry,
  type Locale,
  type Programme,
  type SessionUser,
  accountRoutes,
  itemRoutes,
  itemTypeRoutes,
  linkKindRoutes,
  programmeRoutes,
  workflowRunRoutes,
} from "@mediaapp/shared";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { renderToString } from "react-dom/server";
import { I18nextProvider } from "react-i18next";
import { type Api, ApiError } from "./api.ts";
import { App } from "./app.tsx";
import billing from "./fixtures/billing/index.ts";
import { loads } from "./fixtures/loads.ts";
import notes from "./fixtures/notes/index.ts";
import { MAIN, inWorkspace } from "./fixtures/workspaces.ts";
import { createI18n, loadModuleMessages } from "./i18n.ts";
import {
  currentProposal,
  latestSeason,
  loadItemPage,
  loadNextEpisode,
  loadSeasonPage,
  parseItemSearch,
  proposedEpisode,
} from "./items/data.ts";
import { RefusalMessage } from "./items/failure.tsx";
import { addPage, morePagesOf, pageFailed } from "./items/more.ts";
import { itemPanelsFor } from "./items/panels.tsx";
import { createAppRouter } from "./router.tsx";

const installed = [notes, billing];

const ORG = "0198f2c4-7b8e-7a51-9b3c-2f4d6e8a0c12";
const ME = "0198f2c4-7b8e-7a51-9b3c-2f4d6e8a0c10";
const OTHER = "0198f2c4-7b8e-7a51-9b3c-2f4d6e8a0c11";
/** Someone who changed an item and has left the organization since. */
const GONE = "0198f2c4-7b8e-7a51-9b3c-2f4d6e8a0c13";
/** A member whose account has a blank name. */
const BLANK = "0198f2c4-7b8e-7a51-9b3c-2f4d6e8a0c14";
const PROGRAMME = "0198f2c4-7b8e-7a51-9b3c-2f4d6e8a0d01";
const EPISODE_TYPE = "0198f2c4-7b8e-7a51-9b3c-2f4d6e8a0d02";
const CUT = "0198f2c4-7b8e-7a51-9b3c-2f4d6e8a0d03";

const user: SessionUser = { id: ME, name: "Sara", email: "sara@example.test" };

const MEMBER = [
  ITEM_PERMISSIONS.read,
  ITEM_PERMISSIONS.create,
  ITEM_PERMISSIONS.update,
  ITEM_PERMISSIONS.trash,
];
const OWNER = Object.values(ITEM_PERMISSIONS);

/** An item, made up, with the given id and fields. */
function itemOf(id: string, fields: Partial<Item> = {}): Item {
  return {
    id,
    title: `Item ${id.slice(-2)}`,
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
    homeWorkspace: { number: 0, key: "default", name: null },
    homeWorkspaceHidden: false,
    ...fields,
  };
}

const id = (n: number) =>
  `0198f2c4-7b8e-7a51-9b3c-2f4d6e8a0e${String(n).padStart(2, "0")}`;

const episode45 = itemOf(id(1), {
  title: "المجلة الصباحية — الحلقة 45",
  description: "Live from the northern studio",
  typeId: EPISODE_TYPE,
  programmeId: PROGRAMME,
  season: 5,
  episode: 45,
});
const mine = itemOf(id(2), {
  title: "My trashed promo",
  trashedAt: "2026-12-12T09:00:00.000Z",
});
const theirs = itemOf(id(3), {
  title: "Their trashed clip",
  createdBy: OTHER,
  trashedAt: "2026-12-12T08:00:00.000Z",
});

const types: ItemListEntry[] = [
  {
    id: EPISODE_TYPE,
    key: "episode",
    name: null,
    position: 0,
    archivedAt: null,
  },
];
const kinds: ItemListEntry[] = [
  { id: CUT, key: "cut", name: null, position: 0, archivedAt: null },
];
const programmes: Programme[] = [
  {
    id: PROGRAMME,
    name: "The Morning Magazine",
    episodeNumbering: "per_season",
    archivedAt: null,
    createdAt: "2026-12-01T09:00:00.000Z",
    updatedAt: "2026-12-01T09:00:00.000Z",
  },
];

/** An item with more history than one page: the older entries wait. */
const longHistory = itemOf(id(4), { title: "A much-changed promo" });

/** An item in the trash, with a description. */
const trashedDescribed = itemOf(id(7), {
  title: "A trashed trailer",
  description: "Cut for the spring season",
  trashedAt: "2026-12-12T09:00:00.000Z",
});

/** An item changed by another member, and by someone who has left. */
const sharedHistory = itemOf(id(5), { title: "A shared promo" });

/** An item moved twice: once where the viewer sees both sides, once not. */
const movedItem = itemOf(id(6), { title: "A moved promo" });

/** The server, made up: it answers the items routes and nothing else. */
const api = (async (route: unknown, options?: { params?: unknown }) => {
  if (route === itemRoutes.listItems) {
    return { items: [episode45], nextCursor: null };
  }
  if (route === workflowRunRoutes.getItemWorkflow) return { workflow: null };
  if (route === itemRoutes.getItems) return { items: [], missing: [] };
  if (route === itemRoutes.getItemLineage) {
    const { itemId } = (options?.params ?? {}) as { itemId?: string };
    const item = [longHistory, trashedDescribed].find((i) => i.id === itemId);
    return { item: item ?? episode45, sources: [], derived: [] };
  }
  if (route === itemRoutes.listItemHistory) {
    const { itemId } = (options?.params ?? {}) as { itemId?: string };
    if (itemId === sharedHistory.id) {
      return {
        entries: [GONE, BLANK, OTHER].map((actorId, n) => ({
          id: id(50 + n),
          actorId,
          at: "2026-12-11T09:00:00.000Z",
          changes: { title: { old: `Promo ${n}`, new: `Promo ${n + 1}` } },
        })),
        nextCursor: null,
      };
    }
    if (itemId === movedItem.id) {
      return {
        entries: [
          {
            id: id(60),
            actorId: OTHER,
            at: "2026-12-12T09:00:00.000Z",
            changes: {},
            move: {
              from: {
                workspace: { number: 1, key: null, name: "Studio" },
                hidden: false,
              },
              to: { workspace: null, hidden: true },
            },
          },
          {
            id: id(61),
            actorId: OTHER,
            at: "2026-12-11T09:00:00.000Z",
            changes: {},
            move: {
              from: {
                workspace: { number: 0, key: "default", name: "Newsroom" },
                hidden: false,
              },
              to: {
                workspace: { number: 1, key: null, name: "Studio" },
                hidden: false,
              },
            },
          },
        ],
        nextCursor: null,
      };
    }
    if (itemId !== longHistory.id) return { entries: [], nextCursor: null };
    return {
      entries: [
        {
          id: id(40),
          actorId: ME,
          at: "2026-12-11T09:00:00.000Z",
          changes: {
            title: { old: "A promo", new: longHistory.title },
            description: { old: "For the spring season", new: null },
          },
        },
      ],
      nextCursor: "older",
    };
  }
  if (route === itemRoutes.listTrash) {
    return { items: [mine, theirs], nextCursor: null };
  }
  if (route === itemTypeRoutes.list) return { entries: types };
  if (route === linkKindRoutes.list) return { entries: kinds };
  if (route === programmeRoutes.listProgrammes) return { programmes };
  if (route === accountRoutes.listMemberNames) {
    return {
      members: [
        { userId: OTHER, name: "Zainab Mostafavi" },
        { userId: BLANK, name: "  " },
      ],
    };
  }
  if (route === programmeRoutes.getProgramme) return programmes[0];
  if (route === programmeRoutes.listProgrammeSeasons) {
    return {
      seasons: [
        { season: 4, items: 1_200 },
        { season: 5, items: 40 },
        { season: null, items: 1 },
      ],
    };
  }
  throw new ApiError(404, "error.request.invalid");
}) as Api;

async function renderAt(
  path: string,
  bootstrap: Partial<Bootstrap> = {},
  locale: Locale = "en",
) {
  const full: Bootstrap = {
    orgId: ORG,
    orgName: "Northern Studio",
    role: "member",
    primaryOwner: false,
    modules: ["notes"],
    permissions: MEMBER,
    emailSettings: false,
    ...inWorkspace(MAIN),
    manageMembersIn: [],
    leadsTeam: false,
    severalWorkspaces: false,
    ...bootstrap,
  };
  const i18n = await createI18n(locale, installed);
  await loadModuleMessages(i18n, full.modules);
  const router = createAppRouter({
    modules: installed,
    bootstrap: full,
    user,
    api,
    history: createMemoryHistory({ initialEntries: [path] }),
  });
  await router.load();
  return renderToString(<App i18n={i18n} router={router} />);
}

describe("the items pages", () => {
  beforeEach(() => {
    loads.length = 0;
  });

  it("shows an enabled module's item panel, and never a disabled one's", async () => {
    expect(
      itemPanelsFor(installed, { modules: ["notes"], permissions: [] }).map(
        (panel) => panel.key,
      ),
    ).toEqual(["notes.panel"]);
    const html = await renderAt(`/items/${episode45.id}`);
    expect(html).toContain("Notes on this item");
    expect(html).not.toContain("Invoices for this item");
    expect(loads).not.toContain("billing.panel");
    // Turned on, the other module's panel is there too.
    const both = await renderAt(`/items/${episode45.id}`, {
      modules: ["notes", "billing"],
    });
    expect(both).toContain("Invoices for this item");
  });

  it("shows the description on the item page, to change for those who may", async () => {
    const page = await renderAt(`/items/${episode45.id}`);
    expect(page).toContain("Live from the northern studio");
    expect(page).toContain("Edit description");
    const reader = { permissions: [ITEM_PERMISSIONS.read] };
    const read = await renderAt(`/items/${episode45.id}`, reader);
    expect(read).toContain("Live from the northern studio");
    expect(read).not.toContain("Edit description");

    // Without one: a way to add it, or nothing.
    expect(await renderAt(`/items/${longHistory.id}`)).toContain(
      "Add a description",
    );
    expect(await renderAt(`/items/${longHistory.id}`, {}, "ar")).toContain(
      "إضافة وصف",
    );
    expect(await renderAt(`/items/${longHistory.id}`, reader)).not.toContain(
      "Add a description",
    );
    // An item in the trash is not changed.
    const trashed = await renderAt(`/items/${trashedDescribed.id}`);
    expect(trashed).toContain("Cut for the spring season");
    expect(trashed).not.toContain("Edit description");
    // The history names the change.
    expect(await renderAt(`/items/${longHistory.id}`)).toContain(
      "Description: For the spring season → None",
    );

    // The list takes one for a new item, and shows none.
    const list = await renderAt("/items");
    expect(list).toContain('aria-label="New item description (optional)"');
    expect(list).not.toContain("Live from the northern studio");
    expect(await renderAt("/items", {}, "ar")).toContain(
      'aria-label="وصف العنصر الجديد (اختياري)"',
    );
  });

  it("asks for a new item's type wherever one is made, in both languages", async () => {
    for (const path of ["/items", `/items/programmes/${PROGRAMME}`]) {
      expect(await renderAt(path)).toMatch(
        /<button[^>]*aria-label="Type: None"[^>]*data-choice="new-type"/,
      );
      expect(await renderAt(path, {}, "ar")).toMatch(
        /<button[^>]*aria-label="النوع: لا شيء"[^>]*data-choice="new-type"/,
      );
    }
    const reader = { permissions: [ITEM_PERMISSIONS.read] };
    expect(await renderAt("/items", reader)).not.toContain("new-type");
  });

  it("offers the season filter only once a programme is chosen", async () => {
    const season = 'aria-label="Season"';
    expect(await renderAt("/items")).not.toContain(season);
    expect(await renderAt(`/items?programme=${PROGRAMME}`)).toContain(season);
    // A season in the address without a programme means nothing.
    expect(parseItemSearch({ season: 5 })).toEqual({});
    expect(parseItemSearch({ programme: PROGRAMME, season: "5" })).toEqual({
      programme: PROGRAMME,
      season: 5,
    });
  });

  it("hides what the user's permissions do not allow", async () => {
    // A member restores only what they created, and removes nothing for good.
    const member = await renderAt("/items/trash");
    expect(member).toContain('aria-label="Restore My trashed promo"');
    expect(member).not.toContain("Restore Their trashed clip");
    expect(member).not.toContain('aria-label="Remove');
    const owner = await renderAt("/items/trash", {
      role: "owner",
      permissions: OWNER,
    });
    expect(owner).toContain('aria-label="Restore Their trashed clip"');
    expect(owner).toContain('aria-label="Remove Their trashed clip for good"');

    // Without the permission to create or change items, no way to.
    const reader = { permissions: [ITEM_PERMISSIONS.read] };
    expect(await renderAt("/items", reader)).not.toContain("New item title");
    expect(await renderAt("/items")).toContain("New item title");
    // A new item's home is the current workspace: a member in none reads
    // the items and adds none (#105, section 7).
    const nowhere = await renderAt("/items", inWorkspace(null));
    expect(nowhere).toContain("Episode 45");
    expect(nowhere).not.toContain("New item title");
    const nowhereItem = await renderAt(
      `/items/${episode45.id}`,
      inWorkspace(null),
    );
    expect(nowhereItem).not.toContain("Make a new item from this");
    expect(await renderAt(`/items/${episode45.id}`)).toContain(
      "Make a new item from this",
    );
    const page = await renderAt(`/items/${episode45.id}`, reader);
    expect(page).not.toContain(">Rename<");
    expect(page).not.toContain("Make a new item from this");
    expect(page).not.toContain("Move to trash");
    expect(await renderAt(`/items/${episode45.id}`)).toContain(">Rename<");

    // Without items.read there are no items pages, and no entry.
    const none = await renderAt("/items", { permissions: [] });
    expect(none).toContain("This page does not exist");
    expect(none).not.toContain('href="/items"');
    expect(await renderAt("/")).toContain('href="/items"');
  });

  it("names the taken episode number and links to the item that holds it", async () => {
    const holder = itemOf(id(9), { title: "Episode 45, first cut" });
    const refusal = {
      error: new ApiError(409, "error.item.episode_taken", {
        episode: 45,
        itemId: holder.id,
      }),
      items: new Map([[holder.id, holder]]),
    };
    for (const [locale, words] of [
      ["en", "Episode 45 is already taken by"],
      ["ar", "رقم الحلقة 45 مستخدم بالفعل في"],
    ] as const) {
      const i18n = await createI18n(locale, []);
      const router = createRouter({
        routeTree: createRootRoute({
          component: () => <RefusalMessage refusal={refusal} />,
        }),
        history: createMemoryHistory({ initialEntries: ["/"] }),
      });
      await router.load();
      const html = renderToString(
        <I18nextProvider i18n={i18n}>
          <RouterProvider router={router} />
        </I18nextProvider>,
      );
      expect(html).toContain(words);
      expect(html).toMatch(
        new RegExp(
          `<a[^>]*href="/items/${holder.id}"[^>]*><bdi>Episode 45, first cut</bdi></a>`,
        ),
      );
    }
  });

  it("opens the latest season, and asks the server for one season at a time", async () => {
    expect(
      latestSeason([
        { season: 1, items: 500 },
        { season: 12, items: 480 },
        { season: null, items: 3 },
      ]),
    ).toBe(12);
    expect(latestSeason([{ season: null, items: 3 }])).toBeNull();
    expect(latestSeason([])).toBeUndefined();

    const asked: unknown[] = [];
    const recording = (async (route: unknown, input?: unknown) => {
      asked.push(input);
      return route === programmeRoutes.getNextEpisode
        ? { episode: 8 }
        : { items: [], nextCursor: null };
    }) as Api;
    expect(await loadNextEpisode(recording, PROGRAMME, 3)).toBe(8);
    await loadNextEpisode(recording, PROGRAMME, null);
    await loadSeasonPage(recording, PROGRAMME, 3, "c2");
    await loadSeasonPage(recording, PROGRAMME, null);
    // No season is asked for by leaving the season out.
    expect(asked).toEqual([
      { params: { programmeId: PROGRAMME }, query: { season: 3 } },
      { params: { programmeId: PROGRAMME }, query: {} },
      {
        params: { programmeId: PROGRAMME },
        query: { season: 3, cursor: "c2" },
      },
      { params: { programmeId: PROGRAMME }, query: {} },
    ]);
  });

  it("shows a programme's seasons with their counts, in both languages", async () => {
    const page = await renderAt(`/items/programmes/${PROGRAMME}`);
    expect(page).toContain("Season 4");
    expect(page).toContain("1200 items");
    expect(page).toContain("No season");
    expect(page).toContain("1 item");
    expect(page).toMatch(
      /aria-expanded="true"[^>]*>(?:(?!<\/button>).)*Season 5/,
    );
    expect(page).not.toMatch(
      /aria-expanded="true"[^>]*>(?:(?!<\/button>).)*Season 4/,
    );
    const arabic = await renderAt(`/items/programmes/${PROGRAMME}`, {}, "ar");
    expect(arabic).toContain("الموسم 4");
    expect(arabic).toContain("عنصر واحد");
    expect(arabic).toContain("بلا موسم");
  });

  it("looks on past an empty page that is not the last, until it is told to stop", async () => {
    const asked: (string | undefined)[] = [];
    const answers = (last: boolean) =>
      (async (route: unknown, options?: { query?: { cursor?: string } }) => {
        if (route !== itemRoutes.listItems) return { items: [], missing: [] };
        asked.push(options?.query?.cursor);
        return last && asked.length === 3
          ? { items: [mine], nextCursor: "after" }
          : { items: [], nextCursor: `next-${asked.length}` };
      }) as unknown as Api;
    const search = { q: "promo", noSource: true as const };
    const page = await loadItemPage(answers(true), search);
    expect(page.items).toEqual([mine]);
    expect(page.nextCursor).toBe("after");
    expect(asked).toEqual([undefined, "next-1", "next-2"]);

    asked.length = 0;
    const left = new AbortController();
    left.abort();
    await loadItemPage(answers(false), search, undefined, left.signal);
    expect(asked).toEqual([undefined]);
  });

  it("drops a next page that arrives after the filters changed", () => {
    const first = { search: { q: "promo" } };
    const loading = {
      ...morePagesOf<object, string>(first, "c1"),
      loading: true,
    };
    // The page arrives for the list it was asked for: it is added.
    expect(addPage(loading, first, "page 2", "c2")).toEqual({
      of: first,
      pages: ["page 2"],
      cursor: "c2",
      loading: false,
    });
    // The filters changed meanwhile: the new list stays as it is, with its
    // own cursor and no items of the old question.
    const other = { search: { q: "trailer" } };
    const now = morePagesOf<object, string>(other, "t1");
    expect(addPage(now, first, "page 2", "c2")).toBe(now);
    expect(pageFailed(now, first)).toBe(now);
    expect(pageFailed(loading, first).loading).toBe(false);
  });

  it("offers the older history of an item with more than one page of it", async () => {
    const page = await renderAt(`/items/${longHistory.id}`);
    expect(page).toContain("Show older changes");
    const arabic = await renderAt(`/items/${longHistory.id}`, {}, "ar");
    expect(arabic).toContain("عرض التغييرات الأقدم");
    // All of it on one page: nothing more to ask for.
    expect(await renderAt(`/items/${episode45.id}`)).not.toContain(
      "Show older changes",
    );
  });

  it("describes a move, and calls a workspace the viewer cannot open another workspace", async () => {
    const page = await renderAt(`/items/${movedItem.id}`);
    expect(page).toContain("Moved it from Newsroom to Studio");
    expect(page).toContain("Moved it from Studio to Another workspace");
    const arabic = await renderAt(`/items/${movedItem.id}`, {}, "ar");
    expect(arabic).toContain("نقله من Newsroom إلى Studio");
    expect(arabic).toContain("نقله من Studio إلى مساحة عمل أخرى");
  });

  it("names who changed an item for every role, and calls a former or nameless member a member", async () => {
    for (const role of ["member", "admin", "owner"] as const) {
      const page = await renderAt(`/items/${sharedHistory.id}`, { role });
      const names = [...page.matchAll(/<bdi class="font-medium">([^<]*)</g)];
      expect(names.map((match) => match[1])).toEqual([
        "A member",
        "A member",
        "Zainab Mostafavi",
      ]);
    }
    const arabic = await renderAt(`/items/${sharedHistory.id}`, {}, "ar");
    expect(arabic).toContain('<bdi class="font-medium">عضو</bdi>');
    expect(arabic).toContain('<bdi class="font-medium">Zainab Mostafavi</bdi>');
  });

  it("shows only the server's proposal for the question the form asks now, and keeps a number typed", () => {
    const data = { programme: "as read" };
    const proposal = { of: data, season: 2, episode: 3, failed: false };
    const form = { of: data, season: 2, proposal, typed: null };
    expect(proposedEpisode(form)).toBe("3");
    // Asked for another season, or before the page was read again (with
    // another numbering): the answer is not shown.
    expect(proposedEpisode({ ...form, season: 3 })).toBe("");
    expect(proposedEpisode({ ...form, season: null })).toBe("");
    expect(proposedEpisode({ ...form, of: { programme: "read again" } })).toBe(
      "",
    );
    expect(currentProposal({ ...form, season: 3 })).toBeNull();
    // A number typed over the proposal stays, whatever the season.
    expect(proposedEpisode({ ...form, typed: "9" })).toBe("9");
    expect(proposedEpisode({ ...form, season: 3, typed: "9" })).toBe("9");
    expect(proposedEpisode({ ...form, typed: "" })).toBe("");
    // No number left, or a season that is not a number: nothing proposed.
    expect(
      proposedEpisode({ ...form, proposal: { ...proposal, episode: null } }),
    ).toBe("");
    expect(proposedEpisode({ ...form, season: undefined })).toBe("");
  });

  it("renders in Arabic, with the default types translated", async () => {
    const html = await renderAt("/items", {}, "ar");
    expect(html).toContain("كل العناصر");
    expect(html).toContain("حلقة");
    expect(html).toContain("الموسم 5");
  });
});
