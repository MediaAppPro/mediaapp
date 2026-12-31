// The `items` capability (module contract, section 11; #91): the core record,
// with "made from", episode numbers, the trash and history.
import { randomUUID } from "node:crypto";
import {
  ITEMS_PAGE_DEFAULT,
  ITEMS_SEARCH_SOURCE,
  ITEM_EVENTS,
  ITEM_PERMISSIONS,
  type EpisodeNumbering,
  type Item,
  type ItemInput,
  type ItemLineage,
  type ItemPage,
  type HistoryWorkspace,
  type Items,
  type ItemsFound,
  type ListedItem,
  SEARCH_CAPABILITY,
  SEARCH_LIMIT_MAX,
  type Search,
  type SearchResult,
  type WorkflowMode,
  id as idSchema,
  itemCursor,
  itemFilter,
  itemIds,
  itemInput,
  itemInputs,
  itemPatch,
} from "@mediaapp/shared";
import {
  type SQL,
  and,
  desc,
  eq,
  getTableColumns,
  inArray,
  isNotNull,
  isNull,
  sql,
} from "drizzle-orm";
import type { Transaction } from "../db/client.ts";
import { violatedConstraint } from "../db/errors.ts";
import {
  itemHistory,
  itemLinkKinds,
  itemProgrammes,
  itemTypes,
  items,
  workspaces,
} from "../db/schema.ts";
import { CoreError } from "../errors.ts";
import type { ModuleContext, ModuleUser } from "../modules/manifest.ts";
import {
  type NewRun,
  checkChangedSubject,
  newRun,
  startRuns,
} from "../workflows/runs.ts";
import { tellOfDeparture } from "../workflows/notify.ts";
import { tellModules } from "../workflows/system.ts";
import { workflowFor } from "../workflows/type-settings.ts";
import {
  type Changes,
  type Homes,
  type ItemRow,
  NO_FIELDS,
  changesBetween,
  checkRead,
  decodeCursor,
  denied,
  encodeCursor,
  fieldValues,
  homesOf,
  homesOfRows,
  itemIn,
  joinedTransaction,
  lockLinks,
  parseInput,
  recordChanges,
  requireUser,
  toItem,
} from "./common.ts";

/**
 * Depth past which "made from" is not followed. Cycles are refused, so this
 * only bounds a pathological chain.
 */
const MAX_DEPTH = 10_000;

/** The episode number of a season-less item under `per_season`, and of every item under `across_seasons`. */
const SHARED_SCOPE = -1;

/** Where an episode number must be unique within its programme. */
export function episodeScope(
  numbering: EpisodeNumbering,
  season: number | null,
): number {
  return numbering === "per_season" ? (season ?? SHARED_SCOPE) : SHARED_SCOPE;
}

/** An episode number in a programme's scope. */
interface EpisodeKey {
  programmeId: string;
  scope: number;
  episode: number;
}

const keyOf = ({ programmeId, scope, episode }: EpisodeKey) =>
  `${programmeId}:${scope}:${episode}`;

/** The items that hold these numbers, outside the trash, by key. */
async function episodeHolders(
  tx: Transaction,
  orgId: string,
  keys: readonly EpisodeKey[],
  except: readonly string[] = [],
): Promise<Map<string, string>> {
  if (keys.length === 0) return new Map();
  const rows = await tx
    .select({
      id: items.id,
      programmeId: items.programmeId,
      scope: items.episodeScope,
      episode: items.episode,
    })
    .from(items)
    .where(
      and(
        eq(items.orgId, orgId),
        isNull(items.trashedAt),
        isNotNull(items.episode),
        sql`(${items.programmeId}, ${items.episodeScope}, ${items.episode}) in (${sql.join(
          keys.map(
            (key) =>
              sql`(${key.programmeId}::uuid, ${key.scope}::int, ${key.episode}::int)`,
          ),
          sql`, `,
        )})`,
        except.length > 0
          ? sql`${items.id} not in (${sql.join(
              except.map((id) => sql`${id}::uuid`),
              sql`, `,
            )})`
          : undefined,
      ),
    );
  return new Map(
    rows.map((row) => [
      keyOf({
        programmeId: row.programmeId ?? "",
        scope: row.scope ?? 0,
        episode: row.episode ?? 0,
      }),
      row.id,
    ]),
  );
}

/** The numbers a change claims; the input's index in a batch. */
type Claims = { key: EpisodeKey; index?: number }[];

/**
 * Runs `work`, turning a clash on the episode index that slipped past the
 * check (two changes at the same moment) into `error.item.episode_taken`.
 * PostgreSQL does not say which key clashed on a table with Row-Level
 * Security, so `work` records the numbers it claims in `claims`, and the
 * item that now holds one of them is looked up after the rollback. In a
 * module's transaction (`joined`) that is not possible, since the rollback
 * is still to come, so the holder is not named there.
 */
async function episodeChecked<T>(
  ctx: ModuleContext,
  work: (claims: Claims) => Promise<T>,
  joined?: Transaction,
): Promise<T> {
  const claims: Claims = [];
  try {
    return await work(claims);
  } catch (error) {
    if (violatedConstraint(error) !== "items_episode_unique") throw error;
    const holders = joined
      ? new Map<string, string>()
      : await ctx.db.tx((tx) =>
          episodeHolders(
            tx,
            ctx.org.id,
            claims.map(({ key }) => key),
          ),
        );
    // The other change may have been undone since; the number was taken.
    const taken =
      claims.find(({ key }) => holders.has(keyOf(key))) ?? claims[0];
    if (!taken) throw error;
    throw new CoreError("error.item.episode_taken", 409, {
      episode: taken.key.episode,
      itemId: holders.get(keyOf(taken.key)) ?? null,
      ...(taken.index === undefined ? {} : { index: taken.index }),
    });
  }
}

/** What a change refers to, read in its transaction. */
interface References {
  types: Map<string, { archivedAt: Date | null }>;
  kinds: Map<string, { archivedAt: Date | null }>;
  programmes: Map<
    string,
    { archivedAt: Date | null; episodeNumbering: EpisodeNumbering }
  >;
  sources: Map<string, { trashedAt: Date | null }>;
}

interface Wanted {
  types: Set<string>;
  kinds: Set<string>;
  programmes: Set<string>;
  sources: Set<string>;
}

const nothingWanted = (): Wanted => ({
  types: new Set(),
  kinds: new Set(),
  programmes: new Set(),
  sources: new Set(),
});

/**
 * Reads the types, kinds, programmes and sources a change refers to.
 * Programmes and sources are locked against change until the transaction
 * ends: a programme's numbering, and a source's place outside the trash,
 * hold until the item is written. They are locked in id order, so two
 * changes never wait on each other.
 */
async function loadReferences(
  tx: Transaction,
  orgId: string,
  wanted: Wanted,
): Promise<References> {
  const ids = (set: Set<string>) => [...set].sort();
  // One after the other: a transaction runs one query at a time.
  const types =
    wanted.types.size === 0
      ? []
      : await tx
          .select({ id: itemTypes.id, archivedAt: itemTypes.archivedAt })
          .from(itemTypes)
          .where(
            and(
              eq(itemTypes.orgId, orgId),
              inArray(itemTypes.id, ids(wanted.types)),
            ),
          );
  const kinds =
    wanted.kinds.size === 0
      ? []
      : await tx
          .select({
            id: itemLinkKinds.id,
            archivedAt: itemLinkKinds.archivedAt,
          })
          .from(itemLinkKinds)
          .where(
            and(
              eq(itemLinkKinds.orgId, orgId),
              inArray(itemLinkKinds.id, ids(wanted.kinds)),
            ),
          );
  const programmes =
    wanted.programmes.size === 0
      ? []
      : await tx
          .select({
            id: itemProgrammes.id,
            archivedAt: itemProgrammes.archivedAt,
            episodeNumbering: itemProgrammes.episodeNumbering,
          })
          .from(itemProgrammes)
          .where(
            and(
              eq(itemProgrammes.orgId, orgId),
              inArray(itemProgrammes.id, ids(wanted.programmes)),
            ),
          )
          .orderBy(itemProgrammes.id)
          .for("share");
  const sources =
    wanted.sources.size === 0
      ? []
      : await tx
          .select({ id: items.id, trashedAt: items.trashedAt })
          .from(items)
          .where(
            and(eq(items.orgId, orgId), inArray(items.id, ids(wanted.sources))),
          )
          .orderBy(items.id)
          .for("share");
  return {
    types: new Map(types.map(({ id, ...rest }) => [id, rest])),
    kinds: new Map(kinds.map(({ id, ...rest }) => [id, rest])),
    programmes: new Map(programmes.map(({ id, ...rest }) => [id, rest])),
    sources: new Map(sources.map(({ id, ...rest }) => [id, rest])),
  };
}

type Refuse = (
  code: `error.${string}`,
  status: number,
  params?: Record<string, string | number | null>,
) => CoreError;

const refuse: Refuse = (code, status, params = {}) =>
  new CoreError(code, status, params);

function checkType(refs: References, typeId: string, fail: Refuse) {
  const type = refs.types.get(typeId);
  if (!type) throw fail("error.item.type_not_found", 400, { typeId });
  if (type.archivedAt) throw fail("error.item.type_archived", 409, { typeId });
}

function checkKind(refs: References, kindId: string, fail: Refuse) {
  const kind = refs.kinds.get(kindId);
  if (!kind) throw fail("error.item.kind_not_found", 400, { kindId });
  if (kind.archivedAt) throw fail("error.item.kind_archived", 409, { kindId });
}

function checkProgramme(refs: References, programmeId: string, fail: Refuse) {
  const programme = refs.programmes.get(programmeId);
  if (!programme) {
    throw fail("error.item.programme_not_found", 400, { programmeId });
  }
  if (programme.archivedAt) {
    throw fail("error.item.programme_archived", 409, { programmeId });
  }
}

/**
 * A source must be in the same organization, which Row-Level Security and
 * the query both ensure, and not in the trash.
 */
function checkSource(refs: References, sourceId: string, fail: Refuse) {
  const source = refs.sources.get(sourceId);
  if (!source) throw fail("error.item.source_not_found", 400, { sourceId });
  if (source.trashedAt) {
    throw fail("error.item.source_trashed", 409, { sourceId });
  }
}

/** Whether `itemId` is `sourceId` or one of its sources at any depth. */
async function makesCycle(
  tx: Transaction,
  orgId: string,
  itemId: string,
  sourceId: string,
): Promise<boolean> {
  const { rows } = await tx.execute<{ cycle: boolean }>(sql`
    with recursive up(id, depth) as (
      select ${sourceId}::uuid, 0
      union all
      select i.made_from_id, up.depth + 1
      from core.items i join up on i.id = up.id
      where i.org_id = ${orgId} and i.made_from_id is not null
        and up.depth < ${MAX_DEPTH}
    )
    select exists (select 1 from up where up.id = ${itemId}::uuid) as cycle`);
  return rows[0]?.cycle === true;
}

/** Everything made from `rootId`, at every depth, with the depth. */
async function descendants(
  tx: Transaction,
  orgId: string,
  rootId: string,
): Promise<Map<string, number>> {
  const { rows } = await tx.execute<{ id: string; depth: number }>(sql`
    with recursive down(id, depth) as (
      select i.id, 1 from core.items i
      where i.org_id = ${orgId} and i.made_from_id = ${rootId}::uuid
      union all
      select i.id, down.depth + 1
      from core.items i join down on i.made_from_id = down.id
      where i.org_id = ${orgId} and down.depth < ${MAX_DEPTH}
    )
    select id, depth from down limit ${MAX_DEPTH}`);
  return new Map(rows.map((row) => [row.id, Number(row.depth)]));
}

/**
 * The home workspace of a new item (#105, section 4): the workspace the
 * request, event or job works in, otherwise workspace 0. Not an archived
 * one, which an owner, an admin or a job may still work in. The workspace
 * is held until the transaction ends, so it is not archived in between.
 * `core.home_workspace` reads it acting for the whole organization, because
 * a member who belongs to no workspace cannot open workspace 0, in the one
 * statement: `tx` may be a module's, whose other queries must not.
 */
async function homeWorkspaceFor(
  ctx: ModuleContext,
  tx: Transaction,
): Promise<string> {
  const { rows } = await tx.execute<{ id: string; archived: boolean }>(
    sql`select id, archived from core.home_workspace(${ctx.workspace?.id ?? null}::uuid)`,
  );
  const [home] = rows;
  if (!home) throw new Error("The item's home workspace is missing.");
  if (home.archived) throw new CoreError("error.workspace.archived", 409);
  return home.id;
}

/**
 * The runs that new items start, by the item's id: `rows` as they are about
 * to be written, and `inputs` as they were asked for, in the same order.
 * Refuses the first item whose workflow does not let `userId` create it.
 */
async function newRunsOf(
  tx: Transaction,
  orgId: string,
  userId: string,
  rows: readonly (typeof items.$inferInsert & { id: string })[],
  inputs: readonly ItemInput[],
  batch: boolean,
): Promise<{ itemId: string; homeId: string; run: NewRun }[]> {
  // The items of a batch often share a type; each question is asked once.
  const asked = new Map<string, NewRun | undefined>();
  const started: { itemId: string; homeId: string; run: NewRun }[] = [];
  for (const [index, row] of rows.entries()) {
    const { id: itemId, typeId = null, programmeId = null, workspaceId } = row;
    if (typeId === null) continue;
    const wanted = inputs[index]?.startWorkflow === true;
    const key = `${typeId}:${programmeId}:${wanted}`;
    if (!asked.has(key)) {
      const subject = { typeId, programmeId, workspaceId };
      try {
        asked.set(key, await newRun(tx, orgId, userId, subject, wanted));
      } catch (error) {
        if (batch && error instanceof CoreError) {
          throw new CoreError(error.code, error.status, {
            ...error.params,
            index,
          });
        }
        throw error;
      }
    }
    const run = asked.get(key);
    if (run) started.push({ itemId, homeId: workspaceId, run });
  }
  return started;
}

/**
 * A history entry's changes as a viewer may see them. A move leaves
 * `changes` and comes back in `move`: each side names its workspace only
 * where the viewer can open it, otherwise it is hidden, without its name,
 * number or id (#105, decision 11).
 */
function shownChanges(
  changes: Changes,
  homes: Homes,
): {
  changes: Record<
    string,
    { old: string | number | null; new: string | number | null }
  >;
  move?: { from: HistoryWorkspace; to: HistoryWorkspace };
} {
  const { workspace: moved, ...rest } = changes;
  const shown = rest as Record<
    string,
    { old: string | number | null; new: string | number | null }
  >;
  // Creating an item records its first home; that is not a move.
  if (typeof moved?.old !== "string" || typeof moved.new !== "string") {
    return { changes: shown };
  }
  const side = (value: string): HistoryWorkspace => {
    const home = homes.get(value);
    return home
      ? { workspace: home, hidden: false }
      : { workspace: null, hidden: true };
  };
  return {
    changes: shown,
    move: { from: side(moved.old), to: side(moved.new) },
  };
}

/** The workspace ids history names, for `homesOf`. */
function workspacesIn(changes: Changes): string[] {
  const moved = changes.workspace;
  return moved
    ? [moved.old, moved.new].filter(
        (value): value is string => typeof value === "string",
      )
    : [];
}

/** Locks an item for a change, or refuses with `error.item.not_found`. */
async function lockItem(
  tx: Transaction,
  orgId: string,
  itemId: string,
): Promise<ItemRow> {
  const [row] = await tx
    .select()
    .from(items)
    .where(and(eq(items.orgId, orgId), eq(items.id, itemId)))
    .for("update");
  if (!row) throw new CoreError("error.item.not_found", 404, { itemId });
  return row;
}

async function getItems(
  ctx: ModuleContext,
  input: readonly string[],
): Promise<ItemsFound> {
  await checkRead(ctx);
  const ids = [...new Set(parseInput(itemIds, input))];
  const { rows, homes } = await ctx.db.tx(async (tx) => {
    const rows = await tx
      .select()
      .from(items)
      .where(and(eq(items.orgId, ctx.org.id), inArray(items.id, ids)));
    return { rows, homes: await homesOfRows(tx, ctx.org.id, rows) };
  });
  const found = new Map(rows.map((row) => [row.id, row]));
  return {
    items: ids.flatMap((id) => {
      const row = found.get(id);
      return row ? [toItem(row, homes)] : [];
    }),
    missing: ids.filter((id) => !found.has(id)),
  };
}

/**
 * How many batches of matches one request reads while it looks for items
 * that pass the source filters: at most this many times `SEARCH_LIMIT_MAX`.
 */
const SOURCE_FILTER_BATCHES = 10;

/**
 * A page of a text search with a source filter, which the search provider
 * does not know (#108). The matches are read a batch at a time and filtered
 * here until the page is full, so a page is not empty while a later match
 * passes. It holds one batch and one page of items, never every match.
 *
 * After `SOURCE_FILTER_BATCHES` batches it answers with what it found, which
 * may be nothing, and the cursor to look on from. A page with no
 * `nextCursor` is always the last.
 */
async function sourceFilteredPage({
  query,
  matching,
  cursor,
  limit,
}: {
  query(from: string | undefined, size: number): Promise<SearchResult>;
  matching(ids: readonly string[]): Promise<ListedItem[]>;
  cursor: string | undefined;
  limit: number;
}): Promise<ItemPage> {
  const page: ListedItem[] = [];
  let from = cursor;
  /** The cursor that follows the page's last item. */
  let afterLast = async (): Promise<string | null> => null;
  for (let batch = 0; batch < SOURCE_FILTER_BATCHES; batch++) {
    const start = from;
    const { hits, nextCursor } = await query(start, SEARCH_LIMIT_MAX);
    const found = await matching(hits.map((hit) => hit.id));
    const taken = found.slice(0, limit - page.length);
    const last = taken.at(-1);
    if (last) {
      page.push(...taken);
      // A cursor is the provider's own and only ends a result, so the one
      // inside a batch comes from asking for the batch up to that item.
      const size = hits.findIndex((hit) => hit.id === last.id) + 1;
      afterLast = async () =>
        size === hits.length
          ? nextCursor
          : (await query(start, size)).nextCursor;
    }
    // Another match than the page holds: only then is there a next page.
    if (found.length > taken.length) {
      return { items: page, nextCursor: await afterLast() };
    }
    if (nextCursor === null) return { items: page, nextCursor: null };
    from = nextCursor;
  }
  return { items: page, nextCursor: from ?? null };
}

async function listItems(
  ctx: ModuleContext,
  filterInput: unknown = {},
  cursorInput?: string,
): Promise<ItemPage> {
  await checkRead(ctx);
  const filter = parseInput(itemFilter, filterInput);
  const cursor =
    cursorInput === undefined ? undefined : parseInput(itemCursor, cursorInput);
  const orgId = ctx.org.id;
  const limit = filter.limit ?? ITEMS_PAGE_DEFAULT;
  const text = filter.text?.trim();

  const conditions: (SQL | undefined)[] = [
    eq(items.orgId, orgId),
    isNull(items.trashedAt),
    filter.hasNoSource === undefined
      ? undefined
      : filter.hasNoSource
        ? isNull(items.madeFromId)
        : isNotNull(items.madeFromId),
    // Also checked on the rows of a text search, so an index that is behind
    // never lets through an item that no longer matches.
    filter.typeId ? eq(items.typeId, filter.typeId) : undefined,
    filter.programmeId ? eq(items.programmeId, filter.programmeId) : undefined,
    filter.season === undefined ? undefined : eq(items.season, filter.season),
    filter.madeFromKindId
      ? eq(items.madeFromKindId, filter.madeFromKindId)
      : undefined,
  ];

  if (text) {
    // Matches come from the search provider, best first; the other filters
    // it knows as attributes.
    const search = await ctx.capability<Search>(SEARCH_CAPABILITY);
    // No search provider is set up: nothing is broken, so it is not
    // reported.
    if (!search) {
      throw new CoreError(
        "error.service.unavailable",
        503,
        {},
        {
          report: false,
        },
      );
    }
    const filters: Record<string, string | number> = {};
    if (filter.typeId) filters["type"] = filter.typeId;
    if (filter.programmeId) filters["programme"] = filter.programmeId;
    if (filter.season !== undefined) filters["season"] = filter.season;
    if (filter.madeFromKindId) filters["madeFromKind"] = filter.madeFromKindId;
    const query = (from: string | undefined, size: number) =>
      search.query({
        text,
        sources: [ITEMS_SEARCH_SOURCE],
        filters,
        limit: size,
        ...(from === undefined ? {} : { cursor: from }),
      });
    const { madeFromId } = filter;
    const depths = madeFromId
      ? await ctx.db.tx((tx) => descendants(tx, orgId, madeFromId))
      : undefined;
    if (depths?.size === 0) return { items: [], nextCursor: null };
    /** The items among `hits` that pass every filter, best match first. */
    const matching = async (hits: readonly string[]): Promise<ListedItem[]> => {
      const ids = depths ? hits.filter((id) => depths.has(id)) : hits;
      if (ids.length === 0) return [];
      const { rows, homes } = await ctx.db.tx(async (tx) => {
        const rows = await tx
          .select()
          .from(items)
          .where(and(...conditions, inArray(items.id, ids)));
        return { rows, homes: await homesOfRows(tx, orgId, rows) };
      });
      const byId = new Map(rows.map((row) => [row.id, row]));
      return ids.flatMap((id): ListedItem[] => {
        const row = byId.get(id);
        if (!row) return [];
        const depth = depths?.get(id);
        const item = toItem(row, homes);
        return [depth === undefined ? item : { ...item, depth }];
      });
    };

    // The provider does not know the source filters: they are not equality
    // on one attribute.
    if (filter.hasNoSource === undefined && !filter.madeFromId) {
      const result = await query(cursor, limit);
      return {
        items: await matching(result.hits.map((hit) => hit.id)),
        nextCursor: result.nextCursor,
      };
    }
    return sourceFilteredPage({ query, matching, cursor, limit });
  }

  if (cursor !== undefined) {
    const [at, id] = decodeCursor(cursor);
    conditions.push(
      sql`(${items.updatedAt}, ${items.id}) < (${at}::timestamptz, ${id}::uuid)`,
    );
  }

  const { rows, depths, homes } = await ctx.db.tx(async (tx) => {
    const depths = filter.madeFromId
      ? await descendants(tx, orgId, filter.madeFromId)
      : undefined;
    if (depths?.size === 0) return { rows: [], depths, homes: new Map() };
    const rows = await tx
      .select({
        ...getTableColumns(items),
        cursorAt: sql<string>`${items.updatedAt}::text`,
      })
      .from(items)
      .where(
        and(
          ...conditions,
          depths ? inArray(items.id, [...depths.keys()]) : undefined,
        ),
      )
      .orderBy(desc(items.updatedAt), desc(items.id))
      .limit(limit + 1);
    return { rows, depths, homes: await homesOfRows(tx, orgId, rows) };
  });

  const page = rows.slice(0, limit);
  const last = page.at(-1);
  return {
    items: page.map((row) => {
      const item = toItem(row, homes);
      const depth = depths?.get(row.id);
      return depth === undefined ? item : { ...item, depth };
    }),
    nextCursor:
      rows.length > limit && last
        ? encodeCursor([last.cursorAt, last.id])
        : null,
  };
}

/**
 * Creates items, their fields checked against the rules of #91, section 2.
 * Everything is written in one transaction: the module's own when it passed
 * one (`joined`; module contract, section 6), otherwise one of core's. Joined,
 * it does nothing the module's rollback would not undo.
 */
async function createItems(
  ctx: ModuleContext,
  input: unknown,
  batch: boolean,
  joined?: Transaction,
): Promise<Item[]> {
  const user = await requireUser(ctx, ITEM_PERMISSIONS.create, joined);
  const inputs: ItemInput[] = batch
    ? parseInput(itemInputs, input)
    : [parseInput(itemInput, input)];
  const orgId = ctx.org.id;

  const wanted = nothingWanted();
  for (const entry of inputs) {
    if (entry.typeId) wanted.types.add(entry.typeId);
    if (entry.madeFromKindId) wanted.kinds.add(entry.madeFromKindId);
    if (entry.programmeId) wanted.programmes.add(entry.programmeId);
    if (entry.madeFromId) wanted.sources.add(entry.madeFromId);
  }

  const write = async (tx: Transaction, claims: Claims) => {
    // Before any row lock: a source is locked for share below. A module's
    // transaction may create another item after this one, with a source,
    // while it still holds this one's programme; so there the lock comes
    // before a programme's too.
    if (
      wanted.sources.size > 0 ||
      (joined !== undefined && wanted.programmes.size > 0)
    ) {
      await lockLinks(tx, orgId);
    }
    const refs = await loadReferences(tx, orgId, wanted);
    const workspaceId = await homeWorkspaceFor(ctx, tx);
    const rows: (typeof items.$inferInsert & { id: string })[] = [];
    /** The input that claims each episode number. */
    const claimed = new Map<string, { index: number; key: EpisodeKey }>();

    inputs.forEach((entry, index) => {
      const fail: Refuse = (code, status, params = {}) =>
        refuse(code, status, batch ? { ...params, index } : params);
      const typeId = entry.typeId ?? null;
      const programmeId = entry.programmeId ?? null;
      const season = entry.season ?? null;
      const episode = entry.episode ?? null;
      const madeFromId = entry.madeFromId ?? null;
      const madeFromKindId = entry.madeFromKindId ?? null;

      if (madeFromId && !madeFromKindId) {
        throw fail("error.item.kind_required", 400);
      }
      if (!madeFromId && madeFromKindId) {
        throw fail("error.item.kind_without_source", 400);
      }
      if (
        (season !== null || episode !== null) &&
        (!programmeId || madeFromId)
      ) {
        throw fail("error.item.numbering_not_allowed", 400);
      }
      if (typeId) checkType(refs, typeId, fail);
      if (madeFromKindId) checkKind(refs, madeFromKindId, fail);
      if (madeFromId) checkSource(refs, madeFromId, fail);
      let scope: number | null = null;
      if (programmeId) {
        checkProgramme(refs, programmeId, fail);
        if (episode !== null) {
          const numbering = refs.programmes.get(programmeId)?.episodeNumbering;
          scope = episodeScope(numbering ?? "per_season", season);
          const key = { programmeId, scope, episode };
          const earlier = claimed.get(keyOf(key));
          if (earlier) {
            throw fail("error.item.episode_taken", 409, {
              episode,
              itemId: null,
              otherIndex: earlier.index,
            });
          }
          claimed.set(keyOf(key), { index, key });
          claims.push(batch ? { key, index } : { key });
        }
      }
      rows.push({
        id: randomUUID(),
        orgId,
        title: entry.title,
        description: entry.description ?? null,
        typeId,
        programmeId,
        season,
        episode,
        episodeScope: scope,
        madeFromId,
        madeFromKindId,
        createdBy: user.id,
        workspaceId,
      });
    });

    const holders = await episodeHolders(
      tx,
      orgId,
      [...claimed.values()].map(({ key }) => key),
    );
    for (const [
      key,
      {
        index,
        key: { episode },
      },
    ] of claimed) {
      const holder = holders.get(key);
      if (holder) {
        throw new CoreError("error.item.episode_taken", 409, {
          episode,
          itemId: holder,
          ...(batch ? { index } : {}),
        });
      }
    }

    // Before anything is written, so a refused item leaves nothing behind
    // even in a module's transaction that goes on.
    const runs = await newRunsOf(tx, orgId, user.id, rows, inputs, batch);

    const inserted = await tx.insert(items).values(rows).returning();
    const byId = new Map(inserted.map((row) => [row.id, row]));
    const created = rows.map(({ id }) => byId.get(id) as ItemRow);
    await recordChanges(
      tx,
      orgId,
      user.id,
      created.map((row) => ({
        item: row,
        event: ITEM_EVENTS.created,
        history: changesBetween(NO_FIELDS, fieldValues(row)),
      })),
    );
    await startRuns(tx, orgId, user.id, runs);
    const homes = await homesOfRows(tx, orgId, created);
    return created.map((row) => toItem(row, homes));
  };
  return episodeChecked(
    ctx,
    (claims) =>
      joined ? write(joined, claims) : ctx.db.tx((tx) => write(tx, claims)),
    joined,
  );
}

async function updateItem(
  ctx: ModuleContext,
  idInput: string,
  patchInput: unknown,
): Promise<Item> {
  const user = await requireUser(ctx, ITEM_PERMISSIONS.update);
  const itemId = parseInput(idSchema, idInput);
  const patch = parseInput(itemPatch, patchInput);
  const orgId = ctx.org.id;

  return episodeChecked(ctx, (claims) =>
    ctx.db.tx(async (tx) => {
      // Before any row lock: the item, then its new source, are locked below.
      if (patch.madeFromId) await lockLinks(tx, orgId);
      const row = await lockItem(tx, orgId, itemId);
      if (row.trashedAt)
        throw new CoreError("error.item.trashed", 409, { itemId });

      const pick = <K extends keyof typeof patch & keyof ItemRow>(key: K) =>
        (patch[key] !== undefined ? patch[key] : row[key]) as ItemRow[K];
      const next = {
        title: pick("title"),
        description: pick("description"),
        typeId: pick("typeId"),
        programmeId: pick("programmeId"),
        season: pick("season"),
        episode: pick("episode"),
        madeFromId: pick("madeFromId"),
        madeFromKindId:
          patch.madeFromKindId !== undefined
            ? patch.madeFromKindId
            : pick("madeFromId")
              ? row.madeFromKindId
              : null,
      };
      if (next.madeFromId && !next.madeFromKindId) {
        throw refuse("error.item.kind_required", 400);
      }
      if (!next.madeFromId && next.madeFromKindId) {
        throw refuse("error.item.kind_without_source", 400);
      }
      // Season and episode need a programme and no source; setting a source,
      // or removing the programme, clears them.
      if (!next.programmeId || next.madeFromId) {
        if (
          (patch.season ?? null) !== null ||
          (patch.episode ?? null) !== null
        ) {
          throw refuse("error.item.numbering_not_allowed", 400);
        }
        next.season = null;
        next.episode = null;
      }

      const changed = <K extends keyof typeof next>(key: K) =>
        next[key] !== row[key];
      const wanted = nothingWanted();
      if (next.typeId && changed("typeId")) wanted.types.add(next.typeId);
      if (next.madeFromKindId && changed("madeFromKindId")) {
        wanted.kinds.add(next.madeFromKindId);
      }
      if (
        next.programmeId &&
        (changed("programmeId") || next.episode !== null)
      ) {
        wanted.programmes.add(next.programmeId);
      }
      if (next.madeFromId && changed("madeFromId")) {
        wanted.sources.add(next.madeFromId);
      }
      const refs = await loadReferences(tx, orgId, wanted);
      if (wanted.types.size > 0) checkType(refs, next.typeId ?? "", refuse);
      if (wanted.kinds.size > 0) {
        checkKind(refs, next.madeFromKindId ?? "", refuse);
      }
      if (next.programmeId && changed("programmeId")) {
        checkProgramme(refs, next.programmeId, refuse);
      }
      if (next.madeFromId && changed("madeFromId")) {
        if (next.madeFromId === itemId) {
          throw refuse("error.item.cycle", 409, { sourceId: next.madeFromId });
        }
        checkSource(refs, next.madeFromId, refuse);
        if (await makesCycle(tx, orgId, itemId, next.madeFromId)) {
          throw refuse("error.item.cycle", 409, { sourceId: next.madeFromId });
        }
      }

      if (changed("typeId") || changed("programmeId")) {
        const { typeId, programmeId } = next;
        await checkChangedSubject(tx, orgId, itemId, row, {
          typeId,
          programmeId,
          workspaceId: row.workspaceId,
        });
      }

      let scope: number | null = null;
      if (next.programmeId && next.episode !== null) {
        const numbering = refs.programmes.get(
          next.programmeId,
        )?.episodeNumbering;
        scope = episodeScope(numbering ?? "per_season", next.season);
        const key = {
          programmeId: next.programmeId,
          scope,
          episode: next.episode,
        };
        claims.push({ key });
        const holder = (await episodeHolders(tx, orgId, [key], [itemId])).get(
          keyOf(key),
        );
        if (holder) {
          throw new CoreError("error.item.episode_taken", 409, {
            episode: next.episode,
            itemId: holder,
          });
        }
      }

      const changes = changesBetween(
        fieldValues(row),
        fieldValues({ ...row, ...next }),
      );
      const fields = Object.keys(changes) as (keyof typeof changes)[];
      if (fields.length === 0) return itemIn(tx, orgId, row);
      const [updated] = await tx
        .update(items)
        .set({
          ...next,
          episodeScope: scope,
          version: row.version + 1,
          updatedAt: sql`now()`,
        })
        .where(and(eq(items.orgId, orgId), eq(items.id, itemId)))
        .returning();
      const after = updated as ItemRow;
      await recordChanges(tx, orgId, user.id, [
        { item: after, event: ITEM_EVENTS.updated, fields, history: changes },
      ]);
      return itemIn(tx, orgId, after);
    }),
  );
}

async function itemLineage(
  ctx: ModuleContext,
  idInput: string,
): Promise<ItemLineage> {
  await checkRead(ctx);
  const itemId = parseInput(idSchema, idInput);
  const orgId = ctx.org.id;
  return ctx.db.tx(async (tx) => {
    const [row] = await tx
      .select()
      .from(items)
      .where(and(eq(items.orgId, orgId), eq(items.id, itemId)));
    if (!row) throw new CoreError("error.item.not_found", 404, { itemId });

    const { rows: chain } = await tx.execute<{
      id: string;
      kind_id: string | null;
      depth: number;
    }>(sql`
      with recursive up(id, kind_id, depth) as (
        select i.made_from_id, i.made_from_kind_id, 1 from core.items i
        where i.org_id = ${orgId} and i.id = ${itemId}::uuid
          and i.made_from_id is not null
        union all
        select i.made_from_id, i.made_from_kind_id, up.depth + 1
        from core.items i join up on i.id = up.id
        where i.org_id = ${orgId} and i.made_from_id is not null
          and up.depth < ${MAX_DEPTH}
      )
      select id, kind_id, depth from up order by depth`);
    const depths = await descendants(tx, orgId, itemId);
    const ids = [...chain.map((link) => link.id), ...depths.keys()];
    const related =
      ids.length === 0
        ? []
        : await tx
            .select()
            .from(items)
            .where(and(eq(items.orgId, orgId), inArray(items.id, ids)));
    const byId = new Map(related.map((r) => [r.id, r]));
    const homes = await homesOfRows(tx, orgId, [row, ...related]);

    return {
      item: toItem(row, homes),
      sources: chain.map((link) => {
        const source = byId.get(link.id);
        return {
          id: link.id,
          depth: Number(link.depth),
          kindId: link.kind_id,
          item: source ? toItem(source, homes) : null,
        };
      }),
      derived: [...depths]
        .flatMap(([id, depth]) => {
          const derived = byId.get(id);
          return derived ? [{ ...toItem(derived, homes), depth }] : [];
        })
        .sort(
          (a, b) =>
            a.depth - b.depth ||
            a.createdAt.localeCompare(b.createdAt) ||
            a.id.localeCompare(b.id),
        ),
    };
  });
}

/**
 * Builds the `items` capability for one caller, as the caller's user. Every
 * caller gets the same calls, so the caller itself is not needed.
 */
export function createItemsCapability(ctx: ModuleContext): Items {
  return {
    get: (ids) => getItems(ctx, ids),
    list: (filter, cursor) => listItems(ctx, filter, cursor),
    async create(input, tx) {
      const joined = joinedTransaction(ctx, tx);
      const [created] = await createItems(ctx, input, false, joined);
      return created as Item;
    },
    createMany: (inputs) => createItems(ctx, inputs, true),
    update: (id, patch) => updateItem(ctx, id, patch),
    lineage: (id) => itemLineage(ctx, id),
  };
}

/**
 * Members trash and restore only the items they created; owners and admins
 * any item (#91, section 4).
 */
function mayTrash(user: ModuleUser, row: ItemRow): boolean {
  return (
    user.role === "owner" || user.role === "admin" || row.createdBy === user.id
  );
}

/** Core's own uses of items beyond the capability: the trash and history. */
export function itemsAdmin(ctx: ModuleContext) {
  const orgId = ctx.org.id;

  return {
    /**
     * Whether an item the user creates now, of this type and in this
     * programme, starts a workflow, for the form that creates it: the answer
     * `create` would act on, and nothing else of the workspace's settings,
     * which only its managers read.
     */
    async workflowOfNew(subject: {
      typeId: string;
      programmeId?: string | undefined;
    }): Promise<WorkflowMode> {
      await requireUser(ctx, ITEM_PERMISSIONS.create);
      const applies = await ctx.db.tx(async (tx) =>
        workflowFor(tx, orgId, {
          typeId: subject.typeId,
          programmeId: subject.programmeId ?? null,
          workspaceId: await homeWorkspaceFor(ctx, tx),
        }),
      );
      if (!applies) return "free";
      return applies.required ? "required" : "optional";
    },

    async trash(idInput: string): Promise<Item> {
      const user = await requireUser(ctx, ITEM_PERMISSIONS.trash);
      const itemId = parseInput(idSchema, idInput);
      return ctx.db.tx(async (tx) => {
        const row = await lockItem(tx, orgId, itemId);
        if (!mayTrash(user, row)) throw denied();
        if (row.trashedAt) return itemIn(tx, orgId, row);
        const [updated] = await tx
          .update(items)
          .set({
            trashedAt: sql`now()`,
            version: row.version + 1,
            updatedAt: sql`now()`,
          })
          .where(and(eq(items.orgId, orgId), eq(items.id, itemId)))
          .returning();
        const after = updated as ItemRow;
        await recordChanges(tx, orgId, user.id, [
          {
            item: after,
            event: ITEM_EVENTS.trashed,
            history: changesBetween(fieldValues(row), fieldValues(after)),
          },
        ]);
        return itemIn(tx, orgId, after);
      });
    },

    /**
     * Brings an item back from the trash. Refused while another item holds
     * its episode number, naming that item.
     */
    async restore(idInput: string): Promise<Item> {
      const user = await requireUser(ctx, ITEM_PERMISSIONS.trash);
      const itemId = parseInput(idSchema, idInput);
      return episodeChecked(ctx, (claims) =>
        ctx.db.tx(async (tx) => {
          const row = await lockItem(tx, orgId, itemId);
          if (!mayTrash(user, row)) throw denied();
          if (!row.trashedAt) return itemIn(tx, orgId, row);
          let scope: number | null = null;
          if (row.programmeId && row.episode !== null) {
            const wanted = nothingWanted();
            wanted.programmes.add(row.programmeId);
            const refs = await loadReferences(tx, orgId, wanted);
            const numbering = refs.programmes.get(
              row.programmeId,
            )?.episodeNumbering;
            scope = episodeScope(numbering ?? "per_season", row.season);
            const key = {
              programmeId: row.programmeId,
              scope,
              episode: row.episode,
            };
            claims.push({ key });
            const holder = (
              await episodeHolders(tx, orgId, [key], [itemId])
            ).get(keyOf(key));
            if (holder) {
              throw new CoreError("error.item.episode_taken", 409, {
                episode: row.episode,
                itemId: holder,
              });
            }
          }
          const [updated] = await tx
            .update(items)
            .set({
              trashedAt: null,
              episodeScope: scope,
              version: row.version + 1,
              updatedAt: sql`now()`,
            })
            .where(and(eq(items.orgId, orgId), eq(items.id, itemId)))
            .returning();
          const after = updated as ItemRow;
          await recordChanges(tx, orgId, user.id, [
            {
              item: after,
              event: ITEM_EVENTS.restored,
              history: changesBetween(fieldValues(row), fieldValues(after)),
            },
          ]);
          await tellOfDeparture(tx, orgId, user.id, {
            kind: "item_restored",
            itemId,
          });
          await tellModules(tx, orgId, sql`o.item_id = ${itemId}`);
          return itemIn(tx, orgId, after);
        }),
      );
    },

    /**
     * Moves an item to another home workspace (#105, decision 10): owners
     * and admins only, not into an archived workspace, and not an item in
     * the trash. Recorded in its history and emitted as
     * `items.item.updated` naming `workspace`.
     */
    async move(idInput: string, workspaceInput: string): Promise<Item> {
      const user = await requireUser(ctx, ITEM_PERMISSIONS.update);
      if (user.role !== "owner" && user.role !== "admin") throw denied();
      const itemId = parseInput(idSchema, idInput);
      const workspaceId = parseInput(idSchema, workspaceInput);
      return ctx.db.tx(async (tx) => {
        const row = await lockItem(tx, orgId, itemId);
        if (row.trashedAt) {
          throw new CoreError("error.item.trashed", 409, { itemId });
        }
        // Held until the move commits, so the workspace is not archived
        // in between.
        const [target] = await tx
          .select({ id: workspaces.id, archivedAt: workspaces.archivedAt })
          .from(workspaces)
          .where(
            and(eq(workspaces.orgId, orgId), eq(workspaces.id, workspaceId)),
          )
          .for("share");
        if (!target) throw new CoreError("error.workspace.not_found", 404);
        if (target.archivedAt) {
          throw new CoreError("error.workspace.archived", 409);
        }
        if (target.id === row.workspaceId) return itemIn(tx, orgId, row);
        // Its history follows it, so the policy keeps deciding both alike.
        await tx
          .update(itemHistory)
          .set({ workspaceId: target.id })
          .where(
            and(eq(itemHistory.orgId, orgId), eq(itemHistory.itemId, itemId)),
          );
        const [updated] = await tx
          .update(items)
          .set({
            workspaceId: target.id,
            version: row.version + 1,
            updatedAt: sql`now()`,
          })
          .where(and(eq(items.orgId, orgId), eq(items.id, itemId)))
          .returning();
        const after = updated as ItemRow;
        await recordChanges(tx, orgId, user.id, [
          {
            item: after,
            event: ITEM_EVENTS.updated,
            fields: ["workspace"],
            history: changesBetween(fieldValues(row), fieldValues(after)),
          },
        ]);
        return itemIn(tx, orgId, after);
      });
    },

    /** Removes an item in the trash for good, with its history. */
    async remove(idInput: string): Promise<void> {
      const user = await requireUser(ctx, ITEM_PERMISSIONS.delete);
      const itemId = parseInput(idSchema, idInput);
      await ctx.db.tx(async (tx) => {
        const row = await lockItem(tx, orgId, itemId);
        if (!row.trashedAt) {
          throw new CoreError("error.item.not_trashed", 409, { itemId });
        }
        await tx
          .delete(items)
          .where(and(eq(items.orgId, orgId), eq(items.id, itemId)));
        await recordChanges(tx, orgId, user.id, [
          {
            item: { ...row, version: row.version + 1 },
            event: ITEM_EVENTS.deleted,
          },
        ]);
      });
    },

    /** Items in the trash, most recently trashed first. */
    async listTrash(cursorInput?: string, limit = ITEMS_PAGE_DEFAULT) {
      await checkRead(ctx);
      const after =
        cursorInput === undefined ? undefined : decodeCursor(cursorInput);
      const { rows, homes } = await ctx.db.tx(async (tx) => {
        const rows = await tx
          .select({
            ...getTableColumns(items),
            cursorAt: sql<string>`${items.trashedAt}::text`,
          })
          .from(items)
          .where(
            and(
              eq(items.orgId, orgId),
              isNotNull(items.trashedAt),
              after
                ? sql`(${items.trashedAt}, ${items.id}) < (${after[0]}::timestamptz, ${after[1]}::uuid)`
                : undefined,
            ),
          )
          .orderBy(desc(items.trashedAt), desc(items.id))
          .limit(limit + 1);
        return { rows, homes: await homesOfRows(tx, orgId, rows) };
      });
      const page = rows.slice(0, limit);
      const last = page.at(-1);
      return {
        items: page.map((row) => toItem(row, homes)),
        nextCursor:
          rows.length > limit && last
            ? encodeCursor([last.cursorAt, last.id])
            : null,
      };
    },

    /** An item's changes, newest first. */
    async history(idInput: string, cursorInput?: string, limit = 50) {
      await checkRead(ctx);
      const itemId = parseInput(idSchema, idInput);
      const after =
        cursorInput === undefined ? undefined : decodeCursor(cursorInput);
      const { rows, homes } = await ctx.db.tx(async (tx) => {
        const [exists] = await tx
          .select({ id: items.id })
          .from(items)
          .where(and(eq(items.orgId, orgId), eq(items.id, itemId)));
        if (!exists)
          throw new CoreError("error.item.not_found", 404, { itemId });
        const rows = await tx
          .select({
            id: itemHistory.id,
            actorId: itemHistory.actorId,
            at: itemHistory.at,
            changes: itemHistory.changes,
            cursorAt: sql<string>`${itemHistory.at}::text`,
          })
          .from(itemHistory)
          .where(
            and(
              eq(itemHistory.orgId, orgId),
              eq(itemHistory.itemId, itemId),
              after
                ? sql`(${itemHistory.at}, ${itemHistory.id}) < (${after[0]}::timestamptz, ${after[1]}::uuid)`
                : undefined,
            ),
          )
          .orderBy(desc(itemHistory.at), desc(itemHistory.id))
          .limit(limit + 1);
        const homes = await homesOf(
          tx,
          orgId,
          rows.flatMap((entry) => workspacesIn(entry.changes as Changes)),
        );
        return { rows, homes };
      });
      const page = rows.slice(0, limit);
      const last = page.at(-1);
      return {
        entries: page.map((entry) => ({
          id: entry.id,
          actorId: entry.actorId,
          at: entry.at.toISOString(),
          ...shownChanges(entry.changes as Changes, homes),
        })),
        nextCursor:
          rows.length > limit && last
            ? encodeCursor([last.cursorAt, last.id])
            : null,
      };
    },
  };
}
