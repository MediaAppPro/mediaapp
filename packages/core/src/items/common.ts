// What core's items code shares: input parsing, permission checks, cursors,
// and recording a change (history, events and the search job) in the
// change's transaction.
import { randomUUID } from "node:crypto";
import {
  EPISODE_MAX,
  ITEM_PERMISSIONS,
  type Item,
  type ItemField,
  type SchemaIssue,
  toValidationIssues,
} from "@mediaapp/shared";
import { sql } from "drizzle-orm";
import type { Transaction } from "../db/client.ts";
import { itemHistory, items } from "../db/schema.ts";
import { CoreError } from "../errors.ts";
import type { ModuleContext, ModuleUser } from "../modules/manifest.ts";
import {
  currentTransaction,
  databaseNow,
  writeEvents,
  writeJob,
} from "../modules/outbox.ts";
import { type WorkspaceLabels, workspaceLabels } from "../workspaces/access.ts";

/**
 * Serializes, in one organization until the transaction ends, the changes
 * that lock a source item for share (a new "made from" link) and the
 * changes of a programme's numbering, which lock its numbered items for
 * update. Two link changes then cannot each pass the cycle check and
 * together make a cycle, and a link to a numbered item cannot wait on a
 * numbering change that waits on the linking item. Taken before any row
 * lock.
 */
export async function lockLinks(tx: Transaction, orgId: string): Promise<void> {
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${`core.items.made_from:${orgId}`}, 0))`,
  );
}

/** Keeps the items' documents in the `search` capability current. */
export const ITEMS_INDEX_JOB = "core.items.index";

export type ItemRow = typeof items.$inferSelect;

/** A schema from `@mediaapp/shared`, as far as parsing needs it. */
interface Schema<T> {
  safeParse(
    data: unknown,
  ):
    | { success: true; data: T }
    | { success: false; error: { issues: readonly unknown[] } };
}

/**
 * Parses what a module passed to the capability. A module gets the same
 * refusal an HTTP request would.
 */
export function parseInput<T>(schema: Schema<T>, data: unknown): T {
  const result = schema.safeParse(data);
  if (result.success) return result.data;
  throw new CoreError("error.request.invalid", 400, {
    issues: toValidationIssues(
      "body",
      result.error.issues as readonly SchemaIssue[],
      data,
    ),
  });
}

export const denied = () => new CoreError("error.permission.denied", 403);

/** Reads are open to a handler or job without a user; a user needs `items.read`. */
export async function checkRead(ctx: ModuleContext): Promise<void> {
  checkNoTransaction(ctx);
  if (ctx.user && !(await ctx.can(ITEM_PERMISSIONS.read))) throw denied();
}

/**
 * Writes run as the current user, who must hold the permission. `joined` is
 * the module's own transaction, for the calls that may run inside one. The
 * items permissions are organization-scoped, so checking them opens no
 * transaction and does no I/O.
 */
export async function requireUser(
  ctx: ModuleContext,
  permission: string,
  joined?: Transaction,
): Promise<ModuleUser> {
  if (!joined) checkNoTransaction(ctx);
  if (!ctx.user || !(await ctx.can(permission))) throw denied();
  return ctx.user;
}

function checkNoTransaction(ctx: ModuleContext): void {
  if (currentTransaction(ctx.org.id)) {
    throw new Error(
      "items must not be called inside ctx.db.tx; call it before or after the transaction (only create may join it, when given the transaction)",
    );
  }
}

/**
 * The transaction a module passed to `call`, which may join it: the one
 * `ctx.db.tx` has open for this organization, whose settings core made.
 * Anything else, such as a finished transaction or another organization's,
 * is refused.
 */
export function joinedTransaction(
  ctx: ModuleContext,
  tx: object | undefined,
  call = "items.create",
): Transaction | undefined {
  if (tx === undefined) return undefined;
  const open = currentTransaction(ctx.org.id);
  if (!open || open !== tx) {
    throw new Error(
      `${call} joins only the transaction ctx.db.tx has open; pass the one it gave, while it is open`,
    );
  }
  return open;
}

/** The home workspaces a viewer can open, by id. */
export type Homes = WorkspaceLabels;

/**
 * The workspaces among `workspaceIds` that the transaction can open, by id,
 * to name items' home workspaces (#105, decision 11); `workspaceLabels`.
 */
export const homesOf = workspaceLabels;

/** `homesOf` for the home workspaces of `rows`. */
export function homesOfRows(
  tx: Transaction,
  orgId: string,
  rows: readonly Pick<ItemRow, "workspaceId">[],
): Promise<Homes> {
  return homesOf(
    tx,
    orgId,
    rows.map((row) => row.workspaceId),
  );
}

/** One item as the capability returns it, read in `tx`. */
export async function itemIn(
  tx: Transaction,
  orgId: string,
  row: ItemRow,
): Promise<Item> {
  return toItem(row, await homesOfRows(tx, orgId, [row]));
}

/**
 * An item as the capability returns it. Its home workspace is named only
 * when the viewer can open it (it is in `homes`); otherwise the item says
 * that it is hidden, and nothing names it.
 */
export function toItem(row: ItemRow, homes: Homes): Item {
  const home = homes.get(row.workspaceId);
  return {
    id: row.id,
    title: row.title,
    description: row.description,
    typeId: row.typeId,
    programmeId: row.programmeId,
    season: row.season,
    episode: row.episode,
    madeFromId: row.madeFromId,
    madeFromKindId: row.madeFromKindId,
    createdBy: row.createdBy,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    trashedAt: row.trashedAt?.toISOString() ?? null,
    version: row.version,
    homeWorkspace: home ?? null,
    homeWorkspaceHidden: home === undefined,
  };
}

export type FieldValues = Record<ItemField, string | number | null>;

/** The core fields of an item, as history and events name them. */
export function fieldValues(
  row: Omit<ItemRow, "createdAt" | "updatedAt" | "version" | "createdBy">,
): FieldValues {
  return {
    title: row.title,
    description: row.description,
    typeId: row.typeId,
    programmeId: row.programmeId,
    season: row.season,
    episode: row.episode,
    madeFromId: row.madeFromId,
    madeFromKindId: row.madeFromKindId,
    trashedAt: row.trashedAt?.toISOString() ?? null,
    workspace: row.workspaceId,
  };
}

export const NO_FIELDS: FieldValues = {
  title: null,
  description: null,
  typeId: null,
  programmeId: null,
  season: null,
  episode: null,
  madeFromId: null,
  madeFromKindId: null,
  trashedAt: null,
  workspace: null,
};

export type Changes = Partial<
  Record<
    ItemField,
    { old: string | number | null; new: string | number | null }
  >
>;

/** Each field whose value differs, with its old and new value. */
export function changesBetween(
  before: FieldValues,
  after: FieldValues,
): Changes {
  const changes: Changes = {};
  for (const field of Object.keys(after) as ItemField[]) {
    if (before[field] !== after[field]) {
      changes[field] = { old: before[field], new: after[field] };
    }
  }
  return changes;
}

/** One change to record: the item after it, or as it was for a deletion. */
export interface RecordedChange {
  item: Pick<
    ItemRow,
    "id" | "programmeId" | "season" | "version" | "workspaceId"
  >;
  event: string;
  /** For `items.item.updated`: the changed fields. */
  fields?: readonly ItemField[];
  /** Absent for a deletion, whose history goes with the item. */
  history?: Changes;
}

/**
 * Records changes in the transaction that makes them: a history row each, an
 * event each through the outbox, and one job that brings the search
 * documents up to date once the transaction has committed.
 */
export async function recordChanges(
  tx: Transaction,
  orgId: string,
  actorId: string | null,
  changes: readonly RecordedChange[],
): Promise<void> {
  if (changes.length === 0) return;
  const history = changes.flatMap(({ item, history }) =>
    history
      ? [
          {
            orgId,
            itemId: item.id,
            actorId,
            changes: history,
            workspaceId: item.workspaceId,
          },
        ]
      : [],
  );
  if (history.length > 0) await tx.insert(itemHistory).values(history);

  const occurredAt = new Date().toISOString();
  await writeEvents(
    tx,
    changes.map(({ item, event, fields }) => ({
      id: randomUUID(),
      name: event,
      version: 1,
      orgId,
      occurredAt,
      actor: actorId ? { type: "user", id: actorId } : { type: "system" },
      // Handlers run in the item's home workspace, so what they create
      // for it has the same home (module contract, section 20).
      workspaceId: item.workspaceId,
      payload: {
        id: item.id,
        programmeId: item.programmeId,
        season: item.season,
        version: item.version,
        workspaceId: item.workspaceId,
        ...(fields ? { fields } : {}),
      },
    })),
  );

  await writeJob(tx, {
    id: randomUUID(),
    orgId,
    name: ITEMS_INDEX_JOB,
    data: { ids: changes.map(({ item }) => item.id) },
    queuedAt: (await databaseNow(tx)).toISOString(),
    resumed: false,
    progress: null,
  });
}

/** Where the previous page ended: a timestamp as PostgreSQL wrote it, and an id. */
export type PageCursor = [at: string, id: string];

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** A `timestamptz` as text: `2026-12-13 10:39:47.687202+00`. */
const PG_TIMESTAMP =
  /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(?:\.\d{1,6})?[+-]\d{2}(?::\d{2}){0,2}$/;

/**
 * Whether a timestamp of the shape PG_TIMESTAMP matches names a time that
 * exists: a real day of a real month, an hour below 24, minutes and seconds
 * below 60, and an offset PostgreSQL accepts. PostgreSQL refuses anything
 * else with an error, so such a cursor is refused before the query.
 */
function realTimestamp(value: string): boolean {
  const [date = "", rest = ""] = value.split(" ");
  const [year, month, day] = date.split("-").map(Number);
  const [hour, minute, second] = rest.slice(0, 8).split(":").map(Number);
  const offset = Number(/[+-](\d{2})/.exec(rest.slice(8))?.[1]);
  if (
    year === undefined ||
    month === undefined ||
    day === undefined ||
    hour === undefined ||
    minute === undefined ||
    second === undefined
  ) {
    return false;
  }
  const days = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return (
    year >= 1 &&
    month >= 1 &&
    month <= 12 &&
    day >= 1 &&
    day <= days &&
    hour < 24 &&
    minute < 60 &&
    second < 60 &&
    offset <= 15
  );
}

export function encodeCursor(cursor: PageCursor | EpisodeCursor): string {
  return Buffer.from(JSON.stringify(cursor)).toString("base64url");
}

/** The cursor's JSON, or undefined when it is not JSON. */
function cursorValue(cursor: string): unknown {
  try {
    return JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
  } catch {
    return undefined;
  }
}

const invalidCursor = () =>
  new CoreError("error.request.invalid", 400, {
    issues: [{ in: "query", field: "cursor", code: "invalid_format" }],
  });

export function decodeCursor(cursor: string): PageCursor {
  const value = cursorValue(cursor);
  if (
    !Array.isArray(value) ||
    value.length !== 2 ||
    typeof value[0] !== "string" ||
    typeof value[1] !== "string" ||
    !UUID.test(value[1]) ||
    !PG_TIMESTAMP.test(value[0]) ||
    !realTimestamp(value[0])
  ) {
    throw invalidCursor();
  }
  return value as PageCursor;
}

/**
 * Where the previous page of a season ended: the episode it sorts by (one
 * past the largest for an item without a number), its creation time as
 * PostgreSQL wrote it, and its id.
 */
export type EpisodeCursor = [episode: number, at: string, id: string];

export function decodeEpisodeCursor(cursor: string): EpisodeCursor {
  const value = cursorValue(cursor);
  if (
    !Array.isArray(value) ||
    value.length !== 3 ||
    !Number.isInteger(value[0]) ||
    value[0] < 0 ||
    value[0] > EPISODE_MAX + 1 ||
    typeof value[1] !== "string" ||
    typeof value[2] !== "string" ||
    !PG_TIMESTAMP.test(value[1]) ||
    !realTimestamp(value[1]) ||
    !UUID.test(value[2])
  ) {
    throw invalidCursor();
  }
  return value as EpisodeCursor;
}
