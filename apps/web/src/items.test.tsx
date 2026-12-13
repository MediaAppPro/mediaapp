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
  itemRoutes,
  itemTypeRoutes,
  linkKindRoutes,
  programmeRoutes,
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
import { createI18n, loadModuleMessages } from "./i18n.ts";
import {
  groupBySeason,
  nextFreeEpisode,
  parseItemSearch,
} from "./items/data.ts";
import { RefusalMessage } from "./items/failure.tsx";
import { itemPanelsFor } from "./items/panels.tsx";
import { createAppRouter } from "./router.tsx";

const installed = [notes, billing];

const ORG = "0198f2c4-7b8e-7a51-9b3c-2f4d6e8a0c12";
const ME = "0198f2c4-7b8e-7a51-9b3c-2f4d6e8a0c10";
const OTHER = "0198f2c4-7b8e-7a51-9b3c-2f4d6e8a0c11";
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
    ...fields,
  };
}

const id = (n: number) =>
  `0198f2c4-7b8e-7a51-9b3c-2f4d6e8a0e${String(n).padStart(2, "0")}`;

const episode45 = itemOf(id(1), {
  title: "المجلة الصباحية — الحلقة 45",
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

/** The server, made up: it answers the items routes and nothing else. */
const api = (async (route: unknown) => {
  if (route === itemRoutes.listItems) {
    return { items: [episode45], nextCursor: null };
  }
  if (route === itemRoutes.getItems) return { items: [], missing: [] };
  if (route === itemRoutes.getItemLineage) {
    return { item: episode45, sources: [], derived: [] };
  }
  if (route === itemRoutes.listItemHistory) {
    return { entries: [], nextCursor: null };
  }
  if (route === itemRoutes.listTrash) {
    return { items: [mine, theirs], nextCursor: null };
  }
  if (route === itemTypeRoutes.list) return { entries: types };
  if (route === linkKindRoutes.list) return { entries: kinds };
  if (route === programmeRoutes.listProgrammes) return { programmes };
  throw new ApiError(404, "error.request.invalid");
}) as Api;

async function renderAt(
  path: string,
  bootstrap: Partial<Bootstrap> = {},
  locale: Locale = "en",
) {
  const full: Bootstrap = {
    orgId: ORG,
    role: "member",
    modules: ["notes"],
    permissions: MEMBER,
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

  it("groups a programme's items by season, and proposes the next free episode", () => {
    const items = [
      itemOf(id(11), { season: 2, episode: 3 }),
      itemOf(id(12), { season: null, episode: 1 }),
      itemOf(id(13), { season: 1, episode: 7 }),
      itemOf(id(14), { season: 2, episode: 1 }),
      itemOf(id(15), { season: 2, episode: null }),
    ];
    expect(
      groupBySeason(items).map(({ season, items }) => [
        season,
        items.map((item) => item.episode),
      ]),
    ).toEqual([
      [1, [7]],
      [2, [1, 3, null]],
      [null, [1]],
    ]);
    expect(nextFreeEpisode(items, "per_season", 2)).toBe(4);
    expect(nextFreeEpisode(items, "per_season", 3)).toBe(1);
    expect(nextFreeEpisode(items, "per_season", null)).toBe(2);
    expect(nextFreeEpisode(items, "across_seasons", 3)).toBe(8);
  });

  it("renders in Arabic, with the default types translated", async () => {
    const html = await renderAt("/items", {}, "ar");
    expect(html).toContain("كل العناصر");
    expect(html).toContain("حلقة");
    expect(html).toContain("الموسم 5");
  });
});
