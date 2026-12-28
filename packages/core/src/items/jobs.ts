// Core's jobs for items: keeping their search documents current, and
// emptying the trash once a day (#91, decisions 3 and 8).
import {
  ITEMS_BATCH_MAX,
  ITEMS_SEARCH_SOURCE,
  ITEM_EVENTS,
  SEARCH_CAPABILITY,
  type Search,
  TRASH_DAYS,
} from "@mediaapp/shared";
import { and, eq, inArray, sql } from "drizzle-orm";
import { type Database, withOrgContext } from "../db/client.ts";
import { items } from "../db/schema.ts";
import type { DailyJob } from "../modules/daily-jobs.ts";
import type { ModuleContext } from "../modules/manifest.ts";
import { recordChanges } from "./common.ts";

/** The ids a search job brings up to date. */
function jobIds(data: unknown): string[] {
  const ids = (data as { ids?: unknown } | null)?.ids;
  return Array.isArray(ids)
    ? ids.filter((id): id is string => typeof id === "string")
    : [];
}

/** Rounds of re-reading before a job leaves the rest to the next job. */
const INDEX_ROUNDS = 5;

/**
 * Brings the search documents of some items up to date, from what the items
 * table holds now. Items in the trash and items removed for good leave the
 * index. Two jobs for the same item can run at once, and the one that read
 * first may write last; so after writing, a job reads the items again and
 * writes once more any that changed meanwhile. Runs with no transaction open
 * around the capability calls.
 */
export async function indexItems(
  ctx: ModuleContext,
  data: unknown,
): Promise<void> {
  const search = await ctx.capability<Search>(SEARCH_CAPABILITY);
  // A module that provides search and is turned off for the organization:
  // nothing to keep current until it is back.
  if (!search) return;
  const ids = jobIds(data);
  for (let start = 0; start < ids.length; start += ITEMS_BATCH_MAX) {
    let batch = ids.slice(start, start + ITEMS_BATCH_MAX);
    let rows = await readForIndex(ctx, batch);
    for (let round = 0; round < INDEX_ROUNDS && batch.length > 0; round++) {
      await writeIndex(search, batch, rows);
      const written = stateOf(rows);
      const now = await readForIndex(ctx, batch);
      const current = stateOf(now);
      batch = batch.filter((id) => written.get(id) !== current.get(id));
      rows = now.filter((row) => batch.includes(row.id));
    }
  }
}

async function readForIndex(ctx: ModuleContext, ids: string[]) {
  return ctx.db.tx((tx) =>
    tx
      .select({
        id: items.id,
        title: items.title,
        description: items.description,
        typeId: items.typeId,
        programmeId: items.programmeId,
        season: items.season,
        madeFromKindId: items.madeFromKindId,
        trashedAt: items.trashedAt,
        version: items.version,
        workspaceId: items.workspaceId,
      })
      .from(items)
      .where(and(eq(items.orgId, ctx.org.id), inArray(items.id, ids))),
  );
}

type IndexRow = Awaited<ReturnType<typeof readForIndex>>[number];

/** Each item's version, as written; absent when it is gone. */
function stateOf(rows: IndexRow[]): Map<string, number> {
  return new Map(rows.map((row) => [row.id, row.version]));
}

async function writeIndex(
  search: Search,
  ids: string[],
  rows: IndexRow[],
): Promise<void> {
  const live = rows.filter((row) => row.trashedAt === null);
  const liveIds = new Set(live.map((row) => row.id));
  if (live.length > 0) {
    await search.index(
      live.map((row) => ({
        source: ITEMS_SEARCH_SOURCE,
        id: row.id,
        text: row.title,
        ...(row.description === null ? {} : { detail: row.description }),
        attributes: {
          type: row.typeId,
          programme: row.programmeId,
          season: row.season,
          madeFromKind: row.madeFromKindId,
          // The home workspace, by id, so restricted mode (#107) can filter
          // on it without reindexing.
          workspace: row.workspaceId,
        },
      })),
    );
  }
  const gone = ids.filter((id) => !liveIds.has(id));
  if (gone.length > 0) await search.remove(ITEMS_SEARCH_SOURCE, gone);
}

/** Items removed per transaction when the trash is emptied. */
const PURGE_BATCH = 100;

/**
 * Removes the items trashed more than 30 days ago, in every organization,
 * emitting `items.item.deleted` for each (#91, decision 3). Works in short
 * transactions of up to 100 items. Returns how many it removed.
 */
export async function purgeExpiredTrash(
  db: Database,
  batchSize = PURGE_BATCH,
): Promise<number> {
  // The organizations with expired trash. This transaction sees only items
  // in the trash, of every organization, through the sweep policy.
  const orgs = await db.transaction(async (tx) => {
    await tx.execute(
      sql`select set_config('app.items_trash_sweep', 'on', true)`,
    );
    const { rows } = await tx.execute<{ org_id: string }>(
      sql`select distinct org_id from core.items
          where trashed_at < now() - make_interval(days => ${TRASH_DAYS})`,
    );
    return rows.map((row) => row.org_id);
  });

  let removed = 0;
  for (const orgId of orgs) {
    for (;;) {
      const count = await withOrgContext(db, orgId, async (tx) => {
        const rows = await tx
          .delete(items)
          .where(
            and(
              eq(items.orgId, orgId),
              sql`${items.id} in (
                select id from core.items
                where org_id = ${orgId}
                  and trashed_at < now() - make_interval(days => ${TRASH_DAYS})
                order by trashed_at
                limit ${batchSize}
                for update skip locked)`,
            ),
          )
          .returning({
            id: items.id,
            programmeId: items.programmeId,
            season: items.season,
            version: items.version,
            workspaceId: items.workspaceId,
          });
        await recordChanges(
          tx,
          orgId,
          null,
          rows.map((row) => ({
            item: { ...row, version: row.version + 1 },
            event: ITEM_EVENTS.deleted,
          })),
        );
        return rows.length;
      });
      removed += count;
      if (count < batchSize) break;
    }
  }
  return removed;
}

/** The daily job that empties the trash. */
export function itemsTrashJob(db: Database): DailyJob {
  return {
    name: "core.items-trash",
    at: "03:30",
    run: () => purgeExpiredTrash(db),
  };
}
