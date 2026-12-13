// What items are filed under: programmes with their episode numbering, and
// the organization's lists of item types and of kinds of "made from" (#91,
// section 2). Owners and admins manage them; everyone reads them.
import {
  DEFAULT_ITEM_TYPES,
  DEFAULT_LINK_KINDS,
  type EpisodeNumbering,
  ITEM_LIST_MAX,
  ITEM_PERMISSIONS,
  type ItemListEntry,
  type Programme,
  id as idSchema,
  normalizeSearchText,
} from "@mediaapp/shared";
import { and, asc, count, eq, max, sql } from "drizzle-orm";
import type { Transaction } from "../db/client.ts";
import { violatedConstraint } from "../db/errors.ts";
import { itemLinkKinds, itemProgrammes, itemTypes } from "../db/schema.ts";
import { CoreError } from "../errors.ts";
import type { ModuleContext } from "../modules/manifest.ts";
import { checkRead, lockLinks, parseInput, requireUser } from "./common.ts";

/** The most clashing numbers a refused numbering change lists. */
const CLASHES_LISTED = 20;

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
      const [row] = await ctx.db.tx((tx) =>
        tx
          .select()
          .from(itemProgrammes)
          .where(and(ofOrg, eq(itemProgrammes.id, id))),
      );
      if (!row) throw new CoreError("error.programme.not_found", 404, { id });
      return toProgramme(row);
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
