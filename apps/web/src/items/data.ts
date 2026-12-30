// Core's items on the web side (#91): what the items pages read from the
// API, and the rules they show by. The server checks every rule again.
import {
  ITEM_PERMISSIONS,
  type Item,
  type ItemHistoryEntry,
  type ItemLineage,
  type ItemListEntry,
  type ItemPage,
  type ItemWorkflow,
  type ListedItem,
  type Programme,
  type ProgrammeSeason,
  type Role,
  type VisibleWorkspace,
  type WorkflowMovePage,
  accountRoutes,
  itemRoutes,
  itemTypeRoutes,
  linkKindRoutes,
  programmeRoutes,
  workflowRunRoutes,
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

/**
 * The next page of the list, and the sources it names. The server looks
 * through a limited number of matches per request, so an empty page that is
 * not the last is followed on: the page is empty only when nothing is left.
 * An aborted `signal` stops the search for one.
 */
export async function loadItemPage(
  api: Api,
  search: ItemSearch,
  cursor?: string,
  signal?: AbortSignal,
): Promise<Pick<ItemListData, "items" | "nextCursor" | "related">> {
  const read = (from?: string) =>
    api(itemRoutes.listItems, { query: listQuery(search, from) as never });
  let page = await read(cursor);
  while (
    page.items.length === 0 &&
    page.nextCursor !== null &&
    !signal?.aborted
  ) {
    page = await read(page.nextCursor);
  }
  const related = await itemsById(api, [
    ...page.items.map((item) => item.madeFromId),
    search.madeFrom,
  ]);
  return { items: page.items, nextCursor: page.nextCursor, related };
}

export async function loadItemList(
  api: Api,
  search: ItemSearch,
  signal?: AbortSignal,
): Promise<ItemListData> {
  const [page, lists] = await Promise.all([
    loadItemPage(api, search, undefined, signal),
    loadLists(api),
  ]);
  return { ...lists, ...page, search };
}

/** A page of an item's history, latest first. */
export interface ItemHistoryPage {
  entries: ItemHistoryEntry[];
  nextCursor: string | null;
}

/** An item's workflow, and the newest page of its history. */
export interface ItemWorkflowData {
  run: ItemWorkflow;
  moves: WorkflowMovePage;
}

/** The workflow of an item; null for an item without one. */
export async function loadItemWorkflow(
  api: Api,
  itemId: string,
): Promise<ItemWorkflowData | null> {
  const params = { itemId };
  const { workflow } = await api(workflowRunRoutes.getItemWorkflow, { params });
  if (!workflow) return null;
  const moves = await api(workflowRunRoutes.listItemWorkflowHistory, {
    params,
    query: {},
  });
  return { run: workflow, moves };
}

/** Everything the item page shows of core's. */
export interface ItemPageData extends ItemLists {
  lineage: ItemLineage;
  history: ItemHistoryEntry[];
  historyCursor: string | null;
  workflow: ItemWorkflowData | null;
  /** Names of the organization's members, by user id. */
  people: Map<string, string>;
}

export async function loadItemDetails(
  api: Api,
  itemId: string,
): Promise<ItemPageData> {
  const [lineage, history, workflow, lists, people] = await Promise.all([
    api(itemRoutes.getItemLineage, { params: { itemId } }),
    api(itemRoutes.listItemHistory, { params: { itemId }, query: {} }),
    loadItemWorkflow(api, itemId),
    loadLists(api),
    loadPeople(api),
  ]);
  return {
    ...lists,
    lineage,
    history: history.entries,
    historyCursor: history.nextCursor,
    workflow,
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

/** A programme and its seasons, whose items its page reads on demand. */
export interface ProgrammePageData extends ItemLists {
  programme: Programme;
  /** In season order, the items with no season last. */
  seasons: ProgrammeSeason[];
}

export async function loadProgrammePage(
  api: Api,
  programmeId: string,
): Promise<ProgrammePageData> {
  const [programme, lists, { seasons }] = await Promise.all([
    api(programmeRoutes.getProgramme, { params: { programmeId } }),
    loadLists(api),
    api(programmeRoutes.listProgrammeSeasons, { params: { programmeId } }),
  ]);
  return { ...lists, programme, seasons };
}

/** A page of one season's items (null: no season), in episode order. */
export function loadSeasonPage(
  api: Api,
  programmeId: string,
  season: number | null,
  cursor?: string,
): Promise<ItemPage> {
  return api(programmeRoutes.listSeasonItems, {
    params: { programmeId },
    query: {
      ...(season === null ? {} : { season }),
      ...(cursor ? { cursor } : {}),
    },
  });
}

/** The server's next free episode number for the season; null for none. */
export async function loadNextEpisode(
  api: Api,
  programmeId: string,
  season: number | null,
): Promise<number | null> {
  const { episode } = await api(programmeRoutes.getNextEpisode, {
    params: { programmeId },
    query: season === null ? {} : { season },
  });
  return episode;
}

/**
 * The season a programme's page opens and proposes for a new item: the
 * highest numbered one, otherwise the items with no season. Undefined for a
 * programme with no items.
 */
export function latestSeason(
  seasons: readonly ProgrammeSeason[],
): number | null | undefined {
  const numbered = seasons.filter(({ season }) => season !== null);
  return (numbered.at(-1) ?? seasons.at(-1))?.season;
}

/**
 * What the server proposed, and for which question: the page's data as it
 * was read (which carries the numbering) and the season. `episode` is null
 * when no number is left, or when the server could not be asked.
 */
export interface Proposal {
  of: unknown;
  season: number | null;
  episode: number | null;
  failed: boolean;
}

/**
 * The episode number a new item's form shows: the number typed, if one was;
 * otherwise the server's proposal for the season and data the form has
 * now. A proposal for another season, or for the page as it was before it
 * was read again, is not shown. Nothing is proposed for a season that is
 * not a number (`undefined`).
 */
export function proposedEpisode(input: {
  of: unknown;
  season: number | null | undefined;
  proposal: Proposal | null;
  typed: string | null;
}): string {
  if (input.typed !== null) return input.typed;
  const answer = currentProposal(input);
  return answer?.episode == null ? "" : String(answer.episode);
}

/** The proposal, if it answers the form's question now. */
export function currentProposal(input: {
  of: unknown;
  season: number | null | undefined;
  proposal: Proposal | null;
}): Proposal | null {
  const { proposal } = input;
  if (input.season === undefined || !proposal) return null;
  return proposal.of === input.of && proposal.season === input.season
    ? proposal
    : null;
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

/**
 * Whether the item page names the item's home workspace (#105, section 7):
 * only while the organization has several. The viewer knows it from the
 * bootstrap's `severalWorkspaces` (so a member of workspace 0 alone sees
 * it too), from the workspaces they can open, from a home they cannot open,
 * or from a home other than workspace 0, which every organization keeps.
 */
export function showsHome(
  item: Pick<Item, "homeWorkspace" | "homeWorkspaceHidden">,
  workspaces: readonly VisibleWorkspace[],
  severalWorkspaces = false,
): boolean {
  return (
    severalWorkspaces ||
    workspaces.length > 1 ||
    item.homeWorkspaceHidden ||
    (item.homeWorkspace !== null && item.homeWorkspace.number !== 0)
  );
}

/**
 * Where an owner or admin may move the item (#105, decision 10): every
 * open workspace but its home. Nobody else moves an item, and an item in
 * the trash is not moved.
 */
export function moveTargets(
  item: Pick<Item, "homeWorkspace" | "trashedAt">,
  workspaces: readonly VisibleWorkspace[],
  role: Role,
): VisibleWorkspace[] {
  if (!isAdmin(role) || item.trashedAt !== null) return [];
  return workspaces.filter(
    (workspace) =>
      !workspace.archived && workspace.number !== item.homeWorkspace?.number,
  );
}
