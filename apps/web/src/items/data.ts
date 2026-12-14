// Core's items on the web side (#91): what the items pages read from the
// API, and the rules they show by. The server checks every rule again.
import {
  type EpisodeNumbering,
  ITEM_PERMISSIONS,
  type Item,
  type ItemHistoryEntry,
  type ItemLineage,
  type ItemListEntry,
  type ListedItem,
  type Programme,
  type Role,
  accountRoutes,
  itemRoutes,
  itemTypeRoutes,
  linkKindRoutes,
  programmeRoutes,
} from "@mediaapp/shared";
import type { TFunction } from "i18next";
import type { Api } from "../api.ts";
import { isAdmin } from "../module-admin.ts";

/** The filters of the list of all items, as the address carries them. */
export interface ItemSearch {
  /** Words, word starts and parts of words. */
  q?: string;
  type?: string;
  programme?: string;
  /** Only with a programme. */
  season?: number;
  kind?: string;
  /** Only items made from nothing. */
  noSource?: true;
  /** Everything made from this item, at every depth. */
  madeFrom?: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const idOf = (value: unknown): string | undefined =>
  typeof value === "string" && UUID.test(value) ? value : undefined;

/**
 * The filters in an address, without the values the server would refuse. A
 * season without a programme means nothing, so it is dropped.
 */
export function parseItemSearch(search: Record<string, unknown>): ItemSearch {
  const parsed: ItemSearch = {};
  const q = search["q"];
  if (typeof q === "string" && q.trim() !== "") {
    parsed.q = q.slice(0, 200);
  } else if (typeof q === "number") {
    parsed.q = String(q);
  }
  const type = idOf(search["type"]);
  if (type) parsed.type = type;
  const programme = idOf(search["programme"]);
  if (programme) {
    parsed.programme = programme;
    const season = Number(search["season"]);
    if (
      search["season"] !== undefined &&
      search["season"] !== "" &&
      Number.isInteger(season) &&
      season >= 0 &&
      season <= 9_999
    ) {
      parsed.season = season;
    }
  }
  const kind = idOf(search["kind"]);
  if (kind) parsed.kind = kind;
  if (search["noSource"] === true || search["noSource"] === "true") {
    parsed.noSource = true;
  }
  const madeFrom = idOf(search["madeFrom"]);
  if (madeFrom) parsed.madeFrom = madeFrom;
  return parsed;
}

/** The lists every items page names things from. */
export interface ItemLists {
  types: ItemListEntry[];
  kinds: ItemListEntry[];
  programmes: Programme[];
}

export async function loadLists(api: Api): Promise<ItemLists> {
  const [types, kinds, { programmes }] = await Promise.all([
    api(itemTypeRoutes.list),
    api(linkKindRoutes.list),
    api(programmeRoutes.listProgrammes),
  ]);
  return { types: types.entries, kinds: kinds.entries, programmes };
}

/**
 * Items by id, for the titles of sources and of the items an error names.
 * An id that is missing maps to null: the item was removed for good.
 */
export async function itemsById(
  api: Api,
  ids: readonly (string | null | undefined)[],
): Promise<Map<string, Item | null>> {
  const wanted = [
    ...new Set(ids.filter((id): id is string => typeof id === "string")),
  ];
  const found = new Map<string, Item | null>();
  if (wanted.length === 0) return found;
  const { items, missing } = await api(itemRoutes.getItems, {
    body: { ids: wanted.slice(0, 500) },
  });
  for (const item of items) found.set(item.id, item);
  for (const id of missing) found.set(id, null);
  return found;
}

/** One page of the list of all items, with what it names. */
export interface ItemListData extends ItemLists {
  search: ItemSearch;
  items: ListedItem[];
  nextCursor: string | null;
  /** The sources of the listed items, and the item `madeFrom` names. */
  related: Map<string, Item | null>;
}

/** The server's filter for the address's. */
export function listQuery(search: ItemSearch, cursor?: string) {
  return {
    ...(search.q ? { text: search.q } : {}),
    ...(search.type ? { typeId: search.type } : {}),
    ...(search.programme ? { programmeId: search.programme } : {}),
    ...(search.programme && search.season !== undefined
      ? { season: search.season }
      : {}),
    ...(search.kind ? { madeFromKindId: search.kind } : {}),
    ...(search.noSource ? { hasNoSource: true } : {}),
    ...(search.madeFrom ? { madeFromId: search.madeFrom } : {}),
    ...(cursor ? { cursor } : {}),
  };
}

/** The next page of the list, and the sources it names. */
export async function loadItemPage(
  api: Api,
  search: ItemSearch,
  cursor?: string,
): Promise<Pick<ItemListData, "items" | "nextCursor" | "related">> {
  const page = await api(itemRoutes.listItems, {
    query: listQuery(search, cursor) as never,
  });
  const related = await itemsById(api, [
    ...page.items.map((item) => item.madeFromId),
    search.madeFrom,
  ]);
  return { items: page.items, nextCursor: page.nextCursor, related };
}

export async function loadItemList(
  api: Api,
  search: ItemSearch,
): Promise<ItemListData> {
  const [page, lists] = await Promise.all([
    loadItemPage(api, search),
    loadLists(api),
  ]);
  return { ...lists, ...page, search };
}

/** A page of an item's history, latest first. */
export interface ItemHistoryPage {
  entries: ItemHistoryEntry[];
  nextCursor: string | null;
}

/** Everything the item page shows of core's. */
export interface ItemPageData extends ItemLists {
  lineage: ItemLineage;
  history: ItemHistoryEntry[];
  historyCursor: string | null;
  /** Names of the organization's members, by user id. */
  people: Map<string, string>;
}

export async function loadItemDetails(
  api: Api,
  itemId: string,
): Promise<ItemPageData> {
  const [lineage, history, lists, people] = await Promise.all([
    api(itemRoutes.getItemLineage, { params: { itemId } }),
    api(itemRoutes.listItemHistory, { params: { itemId }, query: {} }),
    loadLists(api),
    loadPeople(api),
  ]);
  return {
    ...lists,
    lineage,
    history: history.entries,
    historyCursor: history.nextCursor,
    people,
  };
}

/**
 * The members' names, which every member may read. Someone who is no longer
 * a member has none: the history calls them "a member", and so does the
 * inbox. Without the names, as when the request fails, everyone is.
 */
export async function loadPeople(api: Api): Promise<Map<string, string>> {
  try {
    const { members } = await api(accountRoutes.listMemberNames);
    // A blank name says nothing: that member is "a member" too.
    return new Map(
      members.flatMap(({ userId, name }) =>
        name.trim() ? [[userId, name] as const] : [],
      ),
    );
  } catch {
    return new Map();
  }
}

/** The most items of one programme its page reads. */
export const PROGRAMME_ITEMS_MAX = 1_000;

/** A programme and its items, which its page groups by season. */
export interface ProgrammePageData extends ItemLists {
  programme: Programme;
  items: ListedItem[];
  /** Whether the programme has more items than the page reads. */
  more: boolean;
}

export async function loadProgrammePage(
  api: Api,
  programmeId: string,
): Promise<ProgrammePageData> {
  const [programme, lists] = await Promise.all([
    api(programmeRoutes.getProgramme, { params: { programmeId } }),
    loadLists(api),
  ]);
  const items: ListedItem[] = [];
  let cursor: string | undefined;
  do {
    const page = await api(itemRoutes.listItems, {
      query: {
        programmeId,
        limit: 100,
        ...(cursor ? { cursor } : {}),
      } as never,
    });
    items.push(...page.items);
    cursor = page.nextCursor ?? undefined;
  } while (cursor && items.length < PROGRAMME_ITEMS_MAX);
  return { ...lists, programme, items, more: cursor !== undefined };
}

/** A season of a programme's page: its number, or null for no season. */
export interface Season {
  season: number | null;
  items: ListedItem[];
}

/**
 * A programme's items by season, in season order, each ordered by episode
 * (items without one after, by title). Items with no season come last.
 */
export function groupBySeason(items: readonly ListedItem[]): Season[] {
  const seasons = new Map<number | null, ListedItem[]>();
  for (const item of items) {
    const list = seasons.get(item.season) ?? [];
    list.push(item);
    seasons.set(item.season, list);
  }
  const byEpisode = (a: ListedItem, b: ListedItem) =>
    (a.episode ?? Number.MAX_SAFE_INTEGER) -
      (b.episode ?? Number.MAX_SAFE_INTEGER) || a.title.localeCompare(b.title);
  return [...seasons]
    .sort(
      ([a], [b]) =>
        (a ?? Number.MAX_SAFE_INTEGER) - (b ?? Number.MAX_SAFE_INTEGER),
    )
    .map(([season, list]) => ({ season, items: list.sort(byEpisode) }));
}

/**
 * The episode number to propose for a new item: one past the highest taken
 * in its numbering scope. A programme that restarts each season counts
 * within the season; an item with no season forms its own scope there.
 */
export function nextFreeEpisode(
  items: readonly Pick<Item, "season" | "episode" | "madeFromId">[],
  numbering: EpisodeNumbering,
  season: number | null,
): number {
  let highest = 0;
  for (const item of items) {
    if (item.episode === null) continue;
    if (numbering === "per_season" && item.season !== season) continue;
    highest = Math.max(highest, item.episode);
  }
  return highest + 1;
}

/**
 * The episode number a new item's form shows: the number typed, if one was;
 * otherwise the next free one for the season, counted from the items and
 * the numbering the page has now. Nothing is proposed for a season that is
 * not a number (`undefined`), or when the programme has more items than
 * the page read.
 */
export function proposedEpisode(input: {
  items: readonly Pick<Item, "season" | "episode" | "madeFromId">[];
  numbering: EpisodeNumbering;
  more: boolean;
  season: number | null | undefined;
  typed: string | null;
}): string {
  if (input.typed !== null) return input.typed;
  if (input.more || input.season === undefined) return "";
  return String(nextFreeEpisode(input.items, input.numbering, input.season));
}

/** What the viewer may do with items, from the bootstrap's permissions. */
export interface ItemAbilities {
  create: boolean;
  update: boolean;
  /** For a member, only items they created. */
  trash: boolean;
  delete: boolean;
  manage: boolean;
}

export function itemAbilities(permissions: readonly string[]): ItemAbilities {
  const has = (key: string) => permissions.includes(key);
  return {
    create: has(ITEM_PERMISSIONS.create),
    update: has(ITEM_PERMISSIONS.update),
    trash: has(ITEM_PERMISSIONS.trash),
    delete: has(ITEM_PERMISSIONS.delete),
    manage: has(ITEM_PERMISSIONS.manage),
  };
}

/**
 * Whether the viewer may move this item to the trash or back: an owner or
 * admin any item, a member those they created.
 */
export function mayTrash(
  abilities: ItemAbilities,
  viewer: { userId?: string; role: Role },
  item: Pick<Item, "createdBy">,
): boolean {
  if (!abilities.trash) return false;
  return (
    isAdmin(viewer.role) ||
    (viewer.userId !== undefined && item.createdBy === viewer.userId)
  );
}

/**
 * The name of a type or a kind: as written when it has one, otherwise the
 * default's translation.
 */
export function entryName(
  t: TFunction,
  list: "type" | "kind",
  entry: ItemListEntry | undefined,
): string {
  if (!entry) return "";
  if (entry.name !== null) return entry.name;
  return t(`app.items.${list}.${entry.key ?? ""}`);
}

/** Entries that can be chosen for something new: not archived. */
export function offered<T extends { archivedAt: string | null; id: string }>(
  entries: readonly T[],
  current?: string | null,
): T[] {
  return entries.filter(
    (entry) => entry.archivedAt === null || entry.id === current,
  );
}
