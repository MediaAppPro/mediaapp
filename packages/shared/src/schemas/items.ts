// The HTTP side of the `items` capability, registered by core at
// `/api/items/...` (module contract, section 11), and core's routes for
// programmes, the lists of types and kinds, the trash and an item's history
// (#91).
import * as z from "zod";
import {
  ITEMS_PAGE_MAX,
  ITEM_LIST_MAX,
  ITEM_LIST_NAME_MAX,
  PROGRAMME_NAME_MAX,
  episodeNumbering,
  item,
  itemCursor,
  itemIds,
  itemInput,
  itemInputs,
  itemLineage,
  itemPage,
  itemPatch,
  itemsFound,
  season,
} from "../contracts/items.ts";
import { noNul } from "../contracts/search.ts";
import { id, timestamp } from "./common.ts";
import { workspaceLabel } from "./workspaces.ts";
import { defineRoutes } from "./routes.ts";
import { workflowMode } from "./workflows.ts";

const itemParams = z.strictObject({ itemId: id });

/** A whole number sent in a query string. */
const queryInt = (schema: z.ZodNumber) => z.coerce.number().pipe(schema);

/** `true` or `false` sent in a query string. */
const queryBoolean = z
  .enum(["true", "false"])
  .transform((value) => value === "true");

const pageQuery = {
  cursor: itemCursor.optional(),
  limit: queryInt(z.number().int().min(1).max(ITEMS_PAGE_MAX)).optional(),
};

/** A change to one field, as history records it. */
const historyValue = z.union([z.string(), z.number(), z.null()]);

/**
 * One side of a move: the workspace when the viewer can open it, otherwise
 * null with `hidden` true, and nothing else names it (#105, decision 11).
 */
export const historyWorkspace = z.object({
  workspace: workspaceLabel.nullable(),
  hidden: z.boolean(),
});
export type HistoryWorkspace = z.infer<typeof historyWorkspace>;

export const itemHistoryEntry = z.object({
  id,
  /** Null for a change made by core itself, or by a deleted user. */
  actorId: id.nullable(),
  at: timestamp,
  /**
   * Each changed core field with its value before and after. The home
   * workspace is never among them; a move is in `move`.
   */
  changes: z.record(
    z.string(),
    z.object({ old: historyValue, new: historyValue }),
  ),
  /** Set when an owner or admin moved the item to another workspace. */
  move: z.object({ from: historyWorkspace, to: historyWorkspace }).optional(),
});
export type ItemHistoryEntry = z.infer<typeof itemHistoryEntry>;

export const itemRoutes = defineRoutes({
  listItems: {
    method: "GET",
    url: "/api/items",
    schema: {
      querystring: z.strictObject({
        text: z.string().max(200).optional(),
        typeId: id.optional(),
        programmeId: id.optional(),
        season: queryInt(season).optional(),
        madeFromKindId: id.optional(),
        hasNoSource: queryBoolean.optional(),
        madeFromId: id.optional(),
        ...pageQuery,
      }),
      response: { 200: itemPage },
    },
  },

  // A POST, so that up to 500 ids fit: they would not in an address.
  getItems: {
    method: "POST",
    url: "/api/items/get",
    schema: {
      body: z.strictObject({ ids: itemIds }),
      response: { 200: itemsFound },
    },
  },

  createItem: {
    method: "POST",
    url: "/api/items",
    schema: {
      body: itemInput,
      response: { 201: item },
    },
  },

  createItems: {
    method: "POST",
    url: "/api/items/batch",
    schema: {
      body: z.strictObject({ items: itemInputs }),
      response: { 201: z.object({ items: z.array(item) }) },
    },
  },

  /**
   * Whether an item the caller creates now, of this type and in this
   * programme, starts a workflow: never, if they ask for it, or always. The
   * answer is for the workspace the request names, which would be the item's
   * home. For whoever may create items.
   */
  getNewItemWorkflow: {
    method: "GET",
    url: "/api/items/new/workflow",
    schema: {
      querystring: z.strictObject({ typeId: id, programmeId: id.optional() }),
      response: { 200: z.object({ mode: workflowMode }) },
    },
  },

  getItem: {
    method: "GET",
    url: "/api/items/:itemId",
    schema: {
      params: itemParams,
      response: { 200: item },
    },
  },

  updateItem: {
    method: "PATCH",
    url: "/api/items/:itemId",
    schema: {
      params: itemParams,
      body: itemPatch,
      response: { 200: item },
    },
  },

  getItemLineage: {
    method: "GET",
    url: "/api/items/:itemId/lineage",
    schema: {
      params: itemParams,
      response: { 200: itemLineage },
    },
  },

  listItemHistory: {
    method: "GET",
    url: "/api/items/:itemId/history",
    schema: {
      params: itemParams,
      querystring: z.strictObject(pageQuery),
      response: {
        200: z.object({
          entries: z.array(itemHistoryEntry),
          nextCursor: itemCursor.nullable(),
        }),
      },
    },
  },

  trashItem: {
    method: "POST",
    url: "/api/items/:itemId/trash",
    schema: {
      params: itemParams,
      response: { 200: item },
    },
  },

  restoreItem: {
    method: "POST",
    url: "/api/items/:itemId/restore",
    schema: {
      params: itemParams,
      response: { 200: item },
    },
  },

  /**
   * Moves an item to another home workspace, named by its id: owners and
   * admins only (#105, decision 10). Not an archived workspace, and not an
   * item in the trash.
   */
  moveItem: {
    method: "POST",
    url: "/api/items/:itemId/move",
    schema: {
      params: itemParams,
      body: z.strictObject({ workspaceId: id }),
      response: { 200: item },
    },
  },

  /** Removes an item in the trash for good. */
  deleteItem: {
    method: "DELETE",
    url: "/api/items/:itemId",
    schema: {
      params: itemParams,
      response: { 204: z.undefined() },
    },
  },

  /** Items in the trash, most recently trashed first. */
  listTrash: {
    method: "GET",
    url: "/api/items/trash",
    schema: {
      querystring: z.strictObject(pageQuery),
      response: { 200: itemPage },
    },
  },
});

/** A programme groups items one level deep. */
export const programme = z.object({
  id,
  name: z.string(),
  episodeNumbering,
  /** Set while archived: kept on its items, not offered for new ones. */
  archivedAt: timestamp.nullable(),
  createdAt: timestamp,
  updatedAt: timestamp,
});
export type Programme = z.infer<typeof programme>;

const programmeName = z
  .string()
  .trim()
  .min(1)
  .max(PROGRAMME_NAME_MAX)
  .refine(noNul);
const programmeParams = z.strictObject({ programmeId: id });

/** A season of a programme, or null for its items with no season. */
export const programmeSeason = z.object({
  season: z.number().int().nullable(),
  /** Its items outside the trash. */
  items: z.number().int().nonnegative(),
});
export type ProgrammeSeason = z.infer<typeof programmeSeason>;

/** One season of a programme; left out, the items with no season. */
const seasonQuery = { season: queryInt(season).optional() };

export const programmeRoutes = defineRoutes({
  /** Every programme, archived ones too, by name. */
  listProgrammes: {
    method: "GET",
    url: "/api/items/programmes",
    schema: {
      response: { 200: z.object({ programmes: z.array(programme) }) },
    },
  },

  createProgramme: {
    method: "POST",
    url: "/api/items/programmes",
    schema: {
      body: z.strictObject({
        name: programmeName,
        episodeNumbering: episodeNumbering.optional(),
      }),
      response: { 201: programme },
    },
  },

  getProgramme: {
    method: "GET",
    url: "/api/items/programmes/:programmeId",
    schema: {
      params: programmeParams,
      response: { 200: programme },
    },
  },

  /**
   * Renames, archives or restores a programme, or changes how it numbers
   * episodes. A numbering change that would make two items clash is refused
   * with the clashing items.
   */
  updateProgramme: {
    method: "PATCH",
    url: "/api/items/programmes/:programmeId",
    schema: {
      params: programmeParams,
      body: z.strictObject({
        name: programmeName.optional(),
        episodeNumbering: episodeNumbering.optional(),
        archived: z.boolean().optional(),
      }),
      response: { 200: programme },
    },
  },

  /**
   * The programme's seasons that have items outside the trash, with how
   * many: in season order, the items with no season last.
   */
  listProgrammeSeasons: {
    method: "GET",
    url: "/api/items/programmes/:programmeId/seasons",
    schema: {
      params: programmeParams,
      response: { 200: z.object({ seasons: z.array(programmeSeason) }) },
    },
  },

  /**
   * One season's items outside the trash, a page at a time, in episode
   * order: items without a number after, oldest first.
   */
  listSeasonItems: {
    method: "GET",
    url: "/api/items/programmes/:programmeId/items",
    schema: {
      params: programmeParams,
      querystring: z.strictObject({ ...seasonQuery, ...pageQuery }),
      response: { 200: itemPage },
    },
  },

  /**
   * The episode number to propose for a new item of the season: one more
   * than the highest held in its numbering scope, 1 when none is, and null
   * when the highest is the largest an episode may have.
   */
  getNextEpisode: {
    method: "GET",
    url: "/api/items/programmes/:programmeId/next-episode",
    schema: {
      params: programmeParams,
      querystring: z.strictObject(seasonQuery),
      response: {
        200: z.object({ episode: z.number().int().nullable() }),
      },
    },
  },
});

/**
 * An entry of the list of item types or of kinds of "made from". A default
 * entry has a `key`, which the web app translates; an added or renamed one
 * has a `name`, shown as written.
 */
export const itemListEntry = z.object({
  id,
  key: z.string().nullable(),
  name: z.string().nullable(),
  position: z.number().int(),
  archivedAt: timestamp.nullable(),
});
export type ItemListEntry = z.infer<typeof itemListEntry>;

const listName = z.string().trim().min(1).max(ITEM_LIST_NAME_MAX).refine(noNul);

/** The routes of one of the two lists, under `/api/items/<path>`. */
function listRoutes<const P extends "types" | "kinds">(path: P, param: string) {
  const params = z.strictObject({ [param]: id });
  const entries = z.object({ entries: z.array(itemListEntry) });
  return {
    list: {
      method: "GET",
      url: `/api/items/${path}`,
      schema: { response: { 200: entries } },
    },
    add: {
      method: "POST",
      url: `/api/items/${path}`,
      schema: {
        body: z.strictObject({ name: listName }),
        response: { 201: itemListEntry },
      },
    },
    /** Renames, archives or restores an entry. Entries are never deleted. */
    update: {
      method: "PATCH",
      url: `/api/items/${path}/:${param}`,
      schema: {
        params,
        body: z.strictObject({
          name: listName.optional(),
          archived: z.boolean().optional(),
        }),
        response: { 200: itemListEntry },
      },
    },
    /** Every entry's id, archived ones too, in the new order. */
    reorder: {
      method: "PUT",
      url: `/api/items/${path}/order`,
      schema: {
        body: z.strictObject({ ids: z.array(id).min(1).max(ITEM_LIST_MAX) }),
        response: { 200: entries },
      },
    },
  } as const;
}

export const itemTypeRoutes = defineRoutes(listRoutes("types", "typeId"));
export const linkKindRoutes = defineRoutes(listRoutes("kinds", "kindId"));
