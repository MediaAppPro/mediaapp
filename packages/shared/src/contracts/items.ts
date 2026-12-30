// The `items` capability (module contract, section 11; #91): core declares and
// provides it, and it is always present. An item is one thing that is made
// and published. Modules attach their own data to an item by its id, as a
// plain value, and read core's fields through this capability.
import * as z from "zod";
import { id, timestamp } from "../schemas/common.ts";
import { workspaceLabel } from "../schemas/workspaces.ts";
import { noNul } from "./search.ts";

/** The capability's name, as given to `ctx.capability`. */
export const ITEMS_CAPABILITY = "items";

/** The source of items' documents in the `search` capability. */
export const ITEMS_SEARCH_SOURCE = "items.item";

/** The most items `get` and `createMany` take per call. */
export const ITEMS_BATCH_MAX = 500;
export const ITEM_TITLE_MAX = 500;
export const ITEM_DESCRIPTION_MAX = 500;
export const SEASON_MAX = 9_999;
export const EPISODE_MAX = 99_999;
export const PROGRAMME_NAME_MAX = 200;
/** The longest name of a type or a kind an owner or admin adds. */
export const ITEM_LIST_NAME_MAX = 100;
/** The most types, or kinds, an organization may have. */
export const ITEM_LIST_MAX = 200;
/** The most items one page of a list returns. */
export const ITEMS_PAGE_MAX = 100;
/** Items per page when no limit is given. */
export const ITEMS_PAGE_DEFAULT = 50;
/** Days an item stays in the trash before core removes it for good. */
export const TRASH_DAYS = 30;

/**
 * The permissions core declares for items (#91, section 4). `trash` covers
 * any item for an owner or admin, and only the items they created for a
 * member.
 */
export const ITEM_PERMISSIONS = {
  read: "items.read",
  create: "items.create",
  update: "items.update",
  trash: "items.trash",
  delete: "items.delete",
  manage: "items.manage",
} as const;

/** The types every organization starts with. The web app translates them. */
export const DEFAULT_ITEM_TYPES = [
  "episode",
  "video",
  "reel",
  "podcast",
  "promo",
  "clip",
] as const;

/** The kinds of "made from" every organization starts with. */
export const DEFAULT_LINK_KINDS = [
  "cut",
  "version",
  "teaser",
  "translation",
  "correction",
] as const;

/** How a programme numbers its episodes. */
export const EPISODE_NUMBERINGS = ["per_season", "across_seasons"] as const;
export type EpisodeNumbering = (typeof EPISODE_NUMBERINGS)[number];
export const episodeNumbering = z.enum(EPISODE_NUMBERINGS);

export const itemTitle = z
  .string()
  .trim()
  .min(1)
  .max(ITEM_TITLE_MAX)
  .refine(noNul);
/** Plain text, trimmed; an empty one is no description. */
export const itemDescription = z
  .string()
  .trim()
  .max(ITEM_DESCRIPTION_MAX)
  .refine(noNul)
  .transform((value) => (value === "" ? null : value));
export const season = z.number().int().min(0).max(SEASON_MAX);
export const episode = z.number().int().min(0).max(EPISODE_MAX);

/** One item, as core holds it. */
export const item = z.object({
  id,
  title: z.string(),
  /** A short description in plain text; null when there is none. */
  description: z.string().nullable(),
  typeId: id.nullable(),
  programmeId: id.nullable(),
  season: z.number().int().nullable(),
  episode: z.number().int().nullable(),
  /** What it was made from. The source may since have been deleted. */
  madeFromId: id.nullable(),
  madeFromKindId: id.nullable(),
  /** Null once the user who created it has been deleted. */
  createdBy: id.nullable(),
  createdAt: timestamp,
  updatedAt: timestamp,
  /** Set while the item is in the trash. */
  trashedAt: timestamp.nullable(),
  /** Grows with each change; every event carries it. */
  version: z.number().int().positive(),
  /**
   * The workspace the item was created in, or moved to by an owner or admin
   * (#105, section 4), when the viewer can open it; otherwise null.
   */
  homeWorkspace: workspaceLabel.nullable(),
  /**
   * True when the viewer cannot open the item's home workspace; then
   * `homeWorkspace` is null and nothing else names it. Always false for
   * owners, admins, event handlers and jobs.
   */
  homeWorkspaceHidden: z.boolean(),
});
export type Item = z.infer<typeof item>;

/**
 * A new item. Only the title is required. Season and episode need a
 * programme and no source; a source needs a kind.
 */
export const itemInput = z.strictObject({
  title: itemTitle,
  description: itemDescription.nullable().optional(),
  typeId: id.nullable().optional(),
  programmeId: id.nullable().optional(),
  season: season.nullable().optional(),
  episode: episode.nullable().optional(),
  madeFromId: id.nullable().optional(),
  madeFromKindId: id.nullable().optional(),
  /**
   * Starts the workflow of a type that is optional in the item's home
   * workspace. A required one starts in any case, and a type that is free
   * has none to start.
   */
  startWorkflow: z.boolean().optional(),
});
export type ItemInput = z.input<typeof itemInput>;

export const itemInputs = z.array(itemInput).min(1).max(ITEMS_BATCH_MAX);

/**
 * A change to an item's core fields: a field left out stays, null clears it.
 * Setting a source clears the season and episode; removing the programme
 * clears them too.
 */
export const itemPatch = z.strictObject({
  title: itemTitle.optional(),
  description: itemDescription.nullable().optional(),
  typeId: id.nullable().optional(),
  programmeId: id.nullable().optional(),
  season: season.nullable().optional(),
  episode: episode.nullable().optional(),
  madeFromId: id.nullable().optional(),
  madeFromKindId: id.nullable().optional(),
});
export type ItemPatch = z.input<typeof itemPatch>;

/**
 * The core fields history and `items.item.updated` name. `workspace` is the
 * home workspace, which only owners and admins change, by moving the item.
 */
export const ITEM_FIELDS = [
  "title",
  "description",
  "typeId",
  "programmeId",
  "season",
  "episode",
  "madeFromId",
  "madeFromKindId",
  "trashedAt",
  "workspace",
] as const;
export type ItemField = (typeof ITEM_FIELDS)[number];

/** Which items `list` returns. Items in the trash are never listed. */
export const itemFilter = z.strictObject({
  /** Words, word starts and parts of words, through the `search` capability. */
  text: z.string().max(200).optional(),
  typeId: id.optional(),
  programmeId: id.optional(),
  season: season.optional(),
  madeFromKindId: id.optional(),
  /** Only items made from nothing. */
  hasNoSource: z.boolean().optional(),
  /** Everything made from this item, at every depth, with the depth. */
  madeFromId: id.optional(),
  limit: z.number().int().min(1).max(ITEMS_PAGE_MAX).optional(),
});
export type ItemFilter = z.input<typeof itemFilter>;

export const itemCursor = z.string().max(1_024);

/** An item in a list; `depth` is set when listing what was made from an item. */
export const listedItem = item.extend({
  depth: z.number().int().positive().optional(),
});
export type ListedItem = z.infer<typeof listedItem>;

/**
 * A page of items: by last update without text, best match first with text.
 * Pass `nextCursor` back for the next page; null on the last. With text and
 * `hasNoSource` or `madeFromId`, one call looks through a limited number of
 * matches, so a page may hold fewer items than `limit`, or none, before the
 * last.
 */
export const itemPage = z.object({
  items: z.array(listedItem),
  nextCursor: itemCursor.nullable(),
});
export type ItemPage = z.infer<typeof itemPage>;

export const itemIds = z.array(id).min(1).max(ITEMS_BATCH_MAX);

/**
 * Items by id, in the trash or not. `missing` lists the ids that do not exist
 * in the organization, including items removed for good.
 */
export const itemsFound = z.object({
  items: z.array(item),
  missing: z.array(id),
});
export type ItemsFound = z.infer<typeof itemsFound>;

/**
 * One step up the chain of sources. `kindId` is how the item one step below
 * was made from it. `item` is null when the source has been removed for
 * good; the chain ends there.
 */
export const lineageSource = z.object({
  id,
  depth: z.number().int().positive(),
  kindId: id.nullable(),
  item: item.nullable(),
});

/** Everything around an item: what it was made from, and what was made from it. */
export const itemLineage = z.object({
  item,
  /** Its source first, then the source's source, and so on. */
  sources: z.array(lineageSource),
  /**
   * Everything made from it at every depth, nearest first. Each entry's
   * `madeFromId` and `madeFromKindId` say what it was made from and how.
   */
  derived: z.array(item.extend({ depth: z.number().int().positive() })),
});
export type ItemLineage = z.infer<typeof itemLineage>;

/**
 * The payload of every `items.item.*` event. `fields` names the changed core
 * fields in `items.item.updated`. Handlers accept unknown fields, which a
 * newer core may add.
 */
export const itemEventPayload = z.object({
  id,
  programmeId: id.nullable(),
  season: z.number().int().nullable(),
  version: z.number().int().positive(),
  /** The item's home workspace, by id. Absent from events of an older core. */
  workspaceId: id.optional(),
  fields: z.array(z.enum(ITEM_FIELDS)).optional(),
});
export type ItemEventPayload = z.infer<typeof itemEventPayload>;

/** The events core emits for items, through the outbox. */
export const ITEM_EVENTS = {
  created: "items.item.created",
  updated: "items.item.updated",
  trashed: "items.item.trashed",
  restored: "items.item.restored",
  deleted: "items.item.deleted",
} as const;

/**
 * What `ctx.capability<Items>("items")` returns. Every call runs in the
 * caller's organization. Reads are open to a handler or job with no user;
 * writes run as the current user and are checked against their permissions.
 * Never called inside `ctx.db.tx`, except `create` when it is given the
 * transaction.
 */
export interface Items {
  /** Up to 500 items by id; missing and deleted ids are reported, not thrown. */
  get(ids: readonly string[]): Promise<ItemsFound>;
  /** Items not in the trash, filtered, a page at a time. */
  list(filter?: ItemFilter, cursor?: string): Promise<ItemPage>;
  /**
   * Creates an item, in a transaction of its own. Transaction-safe (module
   * contract, section 6): given the transaction `ctx.db.tx` passed to the
   * module's `work`, it writes the item, its history and its event there, so
   * they commit or roll back with the module's own rows. Get the capability
   * before opening the transaction, await this call before the transaction's
   * next query, and let an error it throws end the transaction.
   *
   * The workflow that applies to the item starts with it (section 14):
   * always when it is required, and with `startWorkflow` when it is
   * optional. Its "create" step says who may create the item; anyone else is
   * refused with `error.workflow.create_not_allowed`, which names the type.
   */
  create(input: ItemInput, tx?: object): Promise<Item>;
  /** Up to 500 items in one transaction: all are created, or none. */
  createMany(inputs: readonly ItemInput[]): Promise<Item[]>;
  /**
   * Changes an item. A change of its type or programme is refused with
   * `error.workflow.new_item_required`, which names the type, when the item
   * has no workflow and the change would make one required (section 14).
   */
  update(id: string, patch: ItemPatch): Promise<Item>;
  /** What the item was made from, and everything made from it, at every depth. */
  lineage(id: string): Promise<ItemLineage>;
}
