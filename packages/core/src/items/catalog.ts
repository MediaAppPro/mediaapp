// What items are filed under: programmes with their episode numbering, and
// the organization's lists of item types and of kinds of "made from" (#91,
// section 2). Owners and admins manage them; everyone reads them.
import {
  DEFAULT_ITEM_TYPES,
  DEFAULT_LINK_KINDS,
  EPISODE_MAX,
  type EpisodeNumbering,
  ITEMS_PAGE_DEFAULT,
  ITEM_LIST_MAX,
  ITEM_PERMISSIONS,
  type ItemListEntry,
  type ItemPage,
  type Programme,
  type ProgrammeSeason,
  id as idSchema,
  normalizeSearchText,
  season as seasonSchema,
} from "@mediaapp/shared";
import {
  and,
  asc,
  count,
  eq,
  getTableColumns,
  isNotNull,
  isNull,
  max,
  sql,
} from "drizzle-orm";
import type { Transaction } from "../db/client.ts";
import { violatedConstraint } from "../db/errors.ts";
import {
  itemLinkKinds,
  itemProgrammes,
  itemTypes,
  items,
} from "../db/schema.ts";
import { CoreError } from "../errors.ts";
import type { ModuleContext } from "../modules/manifest.ts";
import {
  checkRead,
  decodeEpisodeCursor,
  encodeCursor,
  homesOfRows,
  lockLinks,
  parseInput,
  requireUser,
  toItem,
} from "./common.ts";
import { episodeScope } from "./items.ts";

/** The most clashing numbers a refused numbering change lists. */
const CLASHES_LISTED = 20;

/**
 * What a season's items sort by: the episode, and one past the largest for
 * an item without a number, so those come last.
 */
const episodeOrder = sql<number>`coalesce(${items.episode}, ${sql.raw(
  String(EPISODE_MAX + 1),
)})`;

/**
 * A name as compared for uniqueness: normalized as search text, so case and
 * Arabic letter forms do not count, with its spaces collapsed.
 */
export function nameKey(name: string): string {
  return normalizeSearchText(name).trim().replace(/\s+/gu, " ");
}

/** Gives a new organization the default types and kinds, in `tx`. */
export async function insertItemDefaults(
  tx: Transaction,
  orgId: string,
): Promise<void> {
  await tx
    .insert(itemTypes)
    .values(
      DEFAULT_ITEM_TYPES.map((key, position) => ({ orgId, key, position })),
    );
  await tx
    .insert(itemLinkKinds)
    .values(
      DEFAULT_LINK_KINDS.map((key, position) => ({ orgId, key, position })),
    );
}

type ProgrammeRow = typeof itemProgrammes.$inferSelect;

function toProgramme(row: ProgrammeRow): Programme {
  return {
    id: row.id,
    name: row.name,
    episodeNumbering: row.episodeNumbering,
    archivedAt: row.archivedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

type ListRow = typeof itemTypes.$inferSelect;

function toEntry(row: ListRow): ItemListEntry {
  return {
    id: row.id,
    key: row.key,
    name: row.name,
    position: row.position,
    archivedAt: row.archivedAt?.toISOString() ?? null,
  };
}

/** Turns a duplicated name into `<prefix>.name_taken`. */
async function namesChecked<T>(
  constraint: string,
  code: `error.${string}`,
  work: () => Promise<T>,
): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (violatedConstraint(error) === constraint) {
      throw new CoreError(code, 409);
    }
    throw error;
  }
}

/** One of the two lists: item types, or kinds of "made from". */
function itemList(
  ctx: ModuleContext,
  // Both tables have the same columns.
  table: typeof itemTypes,
  tableName: string,
  prefix: "item_type" | "link_kind",
) {
  const orgId = ctx.org.id;
  const ofOrg = eq(table.orgId, orgId);
  const notFound = (id: string) =>
    new CoreError(`error.${prefix}.not_found`, 404, { id });
  const ordered = (tx: Transaction) =>
    tx
      .select()
      .from(table)
      .where(ofOrg)
      .orderBy(asc(table.position), asc(table.createdAt), asc(table.id));

  return {
    /** Every entry, archived ones too, in their order. */
    async list(): Promise<ItemListEntry[]> {
      await checkRead(ctx);
      return (await ctx.db.tx(ordered)).map(toEntry);
    },

    async add(name: string): Promise<ItemListEntry> {
      await requireUser(ctx, ITEM_PERMISSIONS.manage);
      const trimmed = name.trim();
      return namesChecked(
        `${tableName}_name_unique`,
        `error.${prefix}.name_taken`,
        () =>
          ctx.db.tx(async (tx) => {
            const [stats] = await tx
              .select({ entries: count(), last: max(table.position) })
              .from(table)
              .where(ofOrg);
            if ((stats?.entries ?? 0) >= ITEM_LIST_MAX) {
              throw new CoreError(`error.${prefix}.limit`, 409, {
                maximum: ITEM_LIST_MAX,
              });
            }
            const [row] = await tx
              .insert(table)
              .values({
                orgId,
                name: trimmed,
                nameKey: nameKey(trimmed),
                position: (stats?.last ?? -1) + 1,
              })
              .returning();
            return toEntry(row as ListRow);
          }),
      );
    },

    /**
     * Renames, archives or restores an entry. A default entry that is
     * renamed keeps its key and shows its new name. Entries are never
     * deleted: items keep the ones they have.
     */
    async update(
      idInput: string,
      change: { name?: string | undefined; archived?: boolean | undefined },
    ): Promise<ItemListEntry> {
      await requireUser(ctx, ITEM_PERMISSIONS.manage);
      const id = parseInput(idSchema, idInput);
      return namesChecked(
        `${tableName}_name_unique`,
        `error.${prefix}.name_taken`,
        () =>
          ctx.db.tx(async (tx) => {
            const [row] = await tx
              .select()
              .from(table)
              .where(and(ofOrg, eq(table.id, id)))
              .for("update");
            if (!row) throw notFound(id);
            const name = change.name?.trim();
            const [updated] = await tx
              .update(table)
              .set({
                ...(name === undefined ? {} : { name, nameKey: nameKey(name) }),
                ...(change.archived === undefined
                  ? {}
                  : {
                      archivedAt: change.archived
                        ? (row.archivedAt ?? sql`now()`)
                        : null,
                    }),
                updatedAt: sql`now()`,
              })
              .where(and(ofOrg, eq(table.id, id)))
              .returning();
            return toEntry(updated as ListRow);
          }),
      );
    },

    /** Puts every entry, archived ones too, in the given order. */
    async reorder(ids: readonly string[]): Promise<ItemListEntry[]> {
      await requireUser(ctx, ITEM_PERMISSIONS.manage);
      return ctx.db.tx(async (tx) => {
        const rows = await tx
          .select({ id: table.id })
          .from(table)
          .where(ofOrg)
          .for("update");
        const current = new Set(rows.map((row) => row.id));
        const given = new Set(ids);
        if (
          given.size !== ids.length ||
          given.size !== current.size ||
          ids.some((id) => !current.has(id))
        ) {
          throw new CoreError(`error.${prefix}.order_mismatch`, 400);
        }
        await tx
          .update(table)
          .set({
            position: sql`case ${table.id} ${sql.join(
              ids.map(
                (id, position) => sql`when ${id}::uuid then ${position}::int`,
              ),
              sql` `,
            )} end`,
            updatedAt: sql`now()`,
          })
          .where(ofOrg);
        return (await ordered(tx)).map(toEntry);
      });
    },
  };
}

/** Programmes, and the lists of types and kinds, for one organization. */
export function itemCatalog(ctx: ModuleContext) {
  const orgId = ctx.org.id;
  const ofOrg = eq(itemProgrammes.orgId, orgId);
  /** The programme, or `error.programme.not_found`. */
  const programmeRow = async (tx: Transaction, id: string) => {
    const [row] = await tx
      .select()
      .from(itemProgrammes)
      .where(and(ofOrg, eq(itemProgrammes.id, id)));
    if (!row) throw new CoreError("error.programme.not_found", 404, { id });
    return row;
  };
  /** The programme's items outside the trash. */
  const ofProgramme = (id: string) =>
    and(
      eq(items.orgId, orgId),
      eq(items.programmeId, id),
      isNull(items.trashedAt),
    );
  const nameTaken = <T>(work: () => Promise<T>) =>
    namesChecked(
      "item_programmes_name_unique",
      "error.programme.name_taken",
      work,
    );

  return {
    types: itemList(ctx, itemTypes, "item_types", "item_type"),
    kinds: itemList(
      ctx,
      itemLinkKinds as unknown as typeof itemTypes,
      "item_link_kinds",
      "link_kind",
    ),

    /** Every programme, archived ones too, by name. */
    async listProgrammes(): Promise<Programme[]> {
      await checkRead(ctx);
      const rows = await ctx.db.tx((tx) =>
        tx
          .select()
          .from(itemProgrammes)
          .where(ofOrg)
          .orderBy(asc(itemProgrammes.nameKey), asc(itemProgrammes.id)),
      );
      return rows.map(toProgramme);
    },

    async getProgramme(idInput: string): Promise<Programme> {
      await checkRead(ctx);
      const id = parseInput(idSchema, idInput);
      return toProgramme(await ctx.db.tx((tx) => programmeRow(tx, id)));
    },

    /**
     * The programme's seasons that have items outside the trash, with how
     * many: in season order, the items with no season last.
     */
    async listSeasons(idInput: string): Promise<ProgrammeSeason[]> {
      await checkRead(ctx);
      const id = parseInput(idSchema, idInput);
      const rows = await ctx.db.tx(async (tx) => {
        await programmeRow(tx, id);
        return tx
          .select({ season: items.season, items: count() })
          .from(items)
          .where(ofProgramme(id))
          .groupBy(items.season)
          .orderBy(sql`${items.season} asc nulls last`);
      });
      return rows.map((row) => ({ season: row.season, items: row.items }));
    },

    /**
     * One season's items outside the trash, or those with no season, in
     * episode order: items without a number after, oldest first.
     */
    async listSeasonItems(
      idInput: string,
      seasonInput: number | null,
      cursorInput?: string,
      limit = ITEMS_PAGE_DEFAULT,
    ): Promise<ItemPage> {
      await checkRead(ctx);
      const id = parseInput(idSchema, idInput);
      const season =
        seasonInput === null ? null : parseInput(seasonSchema, seasonInput);
      const after =
        cursorInput === undefined
          ? undefined
          : decodeEpisodeCursor(cursorInput);
      const { rows, homes } = await ctx.db.tx(async (tx) => {
        await programmeRow(tx, id);
        const rows = await tx
          .select({
            ...getTableColumns(items),
            sortEpisode: episodeOrder,
            cursorAt: sql<string>`${items.createdAt}::text`,
          })
          .from(items)
          .where(
            and(
              ofProgramme(id),
              season === null ? isNull(items.season) : eq(items.season, season),
              after
                ? sql`(${episodeOrder}, ${items.createdAt}, ${items.id}) > (${after[0]}::int, ${after[1]}::timestamptz, ${after[2]}::uuid)`
                : undefined,
            ),
          )
          .orderBy(episodeOrder, asc(items.createdAt), asc(items.id))
          .limit(limit + 1);
        return { rows, homes: await homesOfRows(tx, ctx.org.id, rows) };
      });
      const page = rows.slice(0, limit);
      const last = page.at(-1);
      return {
        items: page.map((row) => toItem(row, homes)),
        nextCursor:
          rows.length > limit && last
            ? encodeCursor([last.sortEpisode, last.cursorAt, last.id])
            : null,
      };
    },

    /**
     * The episode number to propose for a new item of `season` (null for
     * no season): one more than the highest number held in its scope under
     * the programme's numbering, 1 when none is held, and null when the
     * highest is `EPISODE_MAX`. Items in the trash hold no number. Numbers
     * below the highest that are free are not proposed.
     */
    async nextEpisode(
      idInput: string,
      seasonInput: number | null,
    ): Promise<{ episode: number | null }> {
      await checkRead(ctx);
      const id = parseInput(idSchema, idInput);
      const season =
        seasonInput === null ? null : parseInput(seasonSchema, seasonInput);
      const highest = await ctx.db.tx(async (tx) => {
        const programme = await programmeRow(tx, id);
        const [found] = await tx
          .select({ highest: max(items.episode) })
          .from(items)
          .where(
            and(
              ofProgramme(id),
              isNotNull(items.episode),
              eq(
                items.episodeScope,
                episodeScope(programme.episodeNumbering, season),
              ),
            ),
          );
        return found?.highest ?? null;
      });
      if (highest === null) return { episode: 1 };
      return { episode: highest >= EPISODE_MAX ? null : highest + 1 };
    },

    async createProgramme(input: {
      name: string;
      episodeNumbering?: EpisodeNumbering | undefined;
    }): Promise<Programme> {
      await requireUser(ctx, ITEM_PERMISSIONS.manage);
      const name = input.name.trim();
      return nameTaken(async () => {
        const [row] = await ctx.db.tx((tx) =>
          tx
            .insert(itemProgrammes)
            .values({
              orgId,
              name,
              nameKey: nameKey(name),
              episodeNumbering: input.episodeNumbering ?? "per_season",
            })
            .returning(),
        );
        return toProgramme(row as ProgrammeRow);
      });
    },

    /**
     * Renames, archives or restores a programme, or changes how it numbers
     * episodes. A numbering change recomputes the scope of its items in the
     * same transaction, and is refused, listing the items, when two of them
     * would hold the same number.
     */
    async updateProgramme(
      idInput: string,
      change: {
        name?: string | undefined;
        episodeNumbering?: EpisodeNumbering | undefined;
        archived?: boolean | undefined;
      },
    ): Promise<Programme> {
      await requireUser(ctx, ITEM_PERMISSIONS.manage);
      const id = parseInput(idSchema, idInput);
      return nameTaken(() =>
        ctx.db.tx(async (tx) => {
          // The programme's items first, in id order, then the programme:
          // the order in which changing an item takes the same locks, so
          // the two never wait on each other. A change that links an item
          // to a source also locks the source, so the link lock comes
          // before both.
          if (change.episodeNumbering) {
            await lockLinks(tx, orgId);
            await tx.execute(sql`
              select id from core.items
              where org_id = ${orgId} and programme_id = ${id}::uuid
                and episode is not null
              order by id
              for update`);
          }
          // Locked, so no item takes a number under the old setting meanwhile:
          // writing an item locks its programme for share.
          const [row] = await tx
            .select()
            .from(itemProgrammes)
            .where(and(ofOrg, eq(itemProgrammes.id, id)))
            .for("update");
          if (!row)
            throw new CoreError("error.programme.not_found", 404, { id });

          const numbering = change.episodeNumbering;
          if (numbering && numbering !== row.episodeNumbering) {
            // As `episodeScope` computes it, for every item at once.
            const scope = sql`case when ${numbering}::text = 'per_season' then coalesce(season, -1) else -1 end`;
            const { rows: clashes } = await tx.execute<{
              episode: number;
              item_ids: string[];
            }>(sql`
              select episode, json_agg(id order by created_at, id) as item_ids
              from core.items
              where org_id = ${orgId} and programme_id = ${id}::uuid
                and episode is not null and trashed_at is null
              group by ${scope}, episode
              having count(*) > 1
              order by episode
              limit ${CLASHES_LISTED}`);
            if (clashes.length > 0) {
              throw new CoreError("error.programme.numbering_clash", 409, {
                clashes: clashes.map((clash) => ({
                  episode: Number(clash.episode),
                  itemIds: clash.item_ids,
                })),
              });
            }
            await tx.execute(sql`
              update core.items set episode_scope = ${scope}
              where org_id = ${orgId} and programme_id = ${id}::uuid
                and episode is not null`);
          }

          const name = change.name?.trim();
          const [updated] = await tx
            .update(itemProgrammes)
            .set({
              ...(name === undefined ? {} : { name, nameKey: nameKey(name) }),
              ...(numbering === undefined
                ? {}
                : { episodeNumbering: numbering }),
              ...(change.archived === undefined
                ? {}
                : {
                    archivedAt: change.archived
                      ? (row.archivedAt ?? sql`now()`)
                      : null,
                  }),
              updatedAt: sql`now()`,
            })
            .where(and(ofOrg, eq(itemProgrammes.id, id)))
            .returning();
          return toProgramme(updated as ProgrammeRow);
        }),
      );
    },
  };
}
