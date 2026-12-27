// Made-up items for layout.html: a programme with seasons and episodes, cuts
// and versions made from an episode, long titles in both scripts, and the
// trash. Every name is invented.
import type {
  Item,
  ItemHistoryEntry,
  ItemLineage,
  ItemListEntry,
  ListedItem,
  Programme,
  ProgrammeSeason,
} from "@mediaapp/shared";

const uuid = (group: string, n: number) =>
  `0198f2c4-7b8e-7a51-9b3c-${group}${String(n).padStart(10, "0")}`;

const ME = "0198f2c4-7b8e-7a51-9b3c-2f4d6e8a0c10";
const COLLEAGUE = "0198f2c4-7b8e-7a51-9b3c-2f4d6e8a0c20";

const DEFAULT_TYPES = ["episode", "video", "reel", "podcast", "promo", "clip"];
const DEFAULT_KINDS = ["cut", "version", "teaser", "translation", "correction"];

export const types: ItemListEntry[] = [
  ...DEFAULT_TYPES.map((key, position) => ({
    id: uuid("71", position),
    key,
    name: null,
    position,
    archivedAt: null,
  })),
  {
    id: uuid("71", 9),
    key: null,
    name: "Behind the scenes",
    position: 6,
    archivedAt: null,
  },
];

export const kinds: ItemListEntry[] = DEFAULT_KINDS.map((key, position) => ({
  id: uuid("72", position),
  key,
  name: null,
  position,
  archivedAt: null,
}));

const typeId = (key: string) => types.find((t) => t.key === key)?.id ?? null;
const kindId = (key: string) => kinds.find((k) => k.key === key)?.id ?? null;

export const programmes: Programme[] = [
  ["المجلة الصباحية", "per_season"],
  ["The Morning Magazine", "across_seasons"],
  [
    "Conversations from the Northern Studio with Guests from Everywhere",
    "per_season",
  ],
].map(([name = "", numbering], index) => ({
  id: uuid("73", index),
  name,
  episodeNumbering: numbering as Programme["episodeNumbering"],
  archivedAt: index === 2 ? "2026-12-01T09:00:00.000Z" : null,
  createdAt: "2026-11-01T09:00:00.000Z",
  updatedAt: "2026-11-01T09:00:00.000Z",
}));

const base = {
  description: null,
  typeId: null,
  programmeId: null,
  season: null,
  episode: null,
  madeFromId: null,
  madeFromKindId: null,
  createdBy: ME,
  createdAt: "2026-12-08T07:30:00.000Z",
  updatedAt: "2026-12-12T10:15:00.000Z",
  trashedAt: null,
  version: 3,
  homeWorkspace: { number: 0, key: "default", name: null },
  homeWorkspaceHidden: false,
} satisfies Omit<Item, "id" | "title">;

const MAGAZINE = programmes[0]?.id ?? null;

/** The episode the item page shows. */
export const item: Item = {
  ...base,
  id: uuid("74", 1),
  title: "المجلة الصباحية — حلقة الافتتاح للموسم الخامس مع ضيوف الاستوديو",
  description:
    "حلقة الافتتاح من الاستوديو الشمالي: لقاء مع فريق الإعداد، وجولة في الموقع الجديد، وأسئلة المشاهدين.\nيُعرض المقطع القصير منها على الموقع أولًا.",
  typeId: typeId("episode"),
  programmeId: MAGAZINE,
  season: 5,
  episode: 45,
};

const cut: Item = {
  ...base,
  id: uuid("74", 2),
  title: "Interview segment, first ten minutes",
  typeId: typeId("clip"),
  madeFromId: item.id,
  madeFromKindId: kindId("cut"),
  createdBy: COLLEAGUE,
};

const vertical: Item = {
  ...base,
  id: uuid("74", 3),
  title: "Interview segment, vertical",
  typeId: typeId("reel"),
  madeFromId: cut.id,
  madeFromKindId: kindId("version"),
};

const teaser: Item = {
  ...base,
  id: uuid("74", 4),
  title: "إعلان تشويقي للحلقة 45",
  typeId: typeId("promo"),
  madeFromId: item.id,
  madeFromKindId: kindId("teaser"),
};

const english: Item = {
  ...base,
  id: uuid("74", 5),
  title: "The Morning Magazine, episode 45, with English subtitles",
  madeFromId: item.id,
  madeFromKindId: kindId("translation"),
};

const earlier: ListedItem[] = [44, 43, 12, 11].map((episode, index) => ({
  ...base,
  id: uuid("74", 10 + index),
  title:
    episode > 40
      ? `المجلة الصباحية — الحلقة ${episode}`
      : `The Morning Magazine, episode ${episode}`,
  typeId: typeId("episode"),
  programmeId: MAGAZINE,
  season: episode > 40 ? 5 : 4,
  episode,
  updatedAt: `2026-12-0${index + 1}T09:00:00.000Z`,
}));

const loose: ListedItem = {
  ...base,
  id: uuid("74", 20),
  title: "Studio tour for the website, no programme and a rather long title",
  typeId: typeId("video"),
};

const extra: ListedItem = {
  ...base,
  id: uuid("74", 21),
  title: "حلقة خاصة بلا موسم",
  programmeId: MAGAZINE,
  episode: 1,
};

export const items: ListedItem[] = [
  item,
  cut,
  vertical,
  teaser,
  english,
  ...earlier,
  loose,
  extra,
];

/**
 * A programme's seasons as the server counts them: the made-up items, and
 * as many again as a long-running season would have, so the counts read as
 * a large programme's.
 */
export function seasonsOf(programmeId: string): ProgrammeSeason[] {
  const counts = new Map<number | null, number>();
  for (const one of items) {
    if (one.programmeId !== programmeId) continue;
    counts.set(one.season, (counts.get(one.season) ?? 0) + 1);
  }
  return [...counts]
    .sort(([a], [b]) => (a ?? Infinity) - (b ?? Infinity))
    .map(([season, count]) => ({
      season,
      items: season === null ? count : count + 1_200,
    }));
}

/** One season's made-up items (null: no season), in episode order. */
export function seasonItems(
  programmeId: string,
  season: number | null,
): ListedItem[] {
  return items
    .filter((one) => one.programmeId === programmeId && one.season === season)
    .sort(
      (a, b) =>
        (a.episode ?? Infinity) - (b.episode ?? Infinity) ||
        a.createdAt.localeCompare(b.createdAt),
    );
}

export const lineage: ItemLineage = {
  item,
  sources: [],
  derived: [
    { ...cut, depth: 1 },
    { ...teaser, depth: 1 },
    { ...english, depth: 1 },
    { ...vertical, depth: 2 },
  ],
};

/** A link longer than a small screen is wide, with nowhere to break. */
const LONG_LINK = `https://example.test/${"northernstudio".repeat(12)}`;

export const history: ItemHistoryEntry[] = [
  {
    id: uuid("75", 4),
    actorId: ME,
    at: "2026-12-12T11:00:00.000Z",
    changes: { description: { old: LONG_LINK, new: item.description } },
  },
  {
    id: uuid("75", 1),
    actorId: COLLEAGUE,
    at: "2026-12-12T10:15:00.000Z",
    changes: { episode: { old: 44, new: 45 } },
  },
  {
    id: uuid("75", 2),
    actorId: ME,
    at: "2026-12-10T08:00:00.000Z",
    changes: {
      programmeId: { old: null, new: MAGAZINE },
      season: { old: null, new: 5 },
    },
  },
  {
    id: uuid("75", 3),
    actorId: ME,
    at: "2026-12-08T07:30:00.000Z",
    changes: {
      title: { old: null, new: item.title },
    },
  },
];

export const trashed: Item[] = [
  {
    ...base,
    id: uuid("76", 1),
    title: "Old promo for the summer schedule, replaced by a newer one",
    typeId: typeId("promo"),
    trashedAt: "2026-12-11T16:20:00.000Z",
  },
  {
    ...base,
    id: uuid("76", 2),
    title: "مقطع مكرر من الحلقة 44",
    createdBy: COLLEAGUE,
    trashedAt: "2026-12-09T12:00:00.000Z",
  },
];
