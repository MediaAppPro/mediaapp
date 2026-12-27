// The `search` capability (#91, decision 8): a required capability declared
// by core, with core's PostgreSQL provider as the default. A provider indexes
// documents and answers queries; it knows nothing about what a document
// stands for. Every provider applies `normalizeSearchText` to documents and to
// queries.
import * as z from "zod";

/** The capability's name, as given to `ctx.capability`. */
export const SEARCH_CAPABILITY = "search";

/** The most documents `index` takes, and the most ids `remove` takes, per call. */
export const SEARCH_BATCH_MAX = 500;
/** The longest text a document may carry. */
export const SEARCH_TEXT_MAX = 20_000;
/** The longest query text. */
export const SEARCH_QUERY_MAX = 200;
/** The most results one query returns. */
export const SEARCH_LIMIT_MAX = 100;
/** Results per query when no limit is given. */
export const SEARCH_LIMIT_DEFAULT = 20;
/** The most attributes a document, or a query's filters, may have. */
export const SEARCH_ATTRIBUTES_MAX = 32;

const kebab = "[a-z][a-z0-9]*(?:-[a-z0-9]+)*";

/** PostgreSQL text and jsonb cannot hold U+0000. */
/** PostgreSQL text cannot hold U+0000. */
export const noNul = (value: string) => !value.includes("\u0000");

/**
 * Where a document comes from: its owner's id, a dot, then what it is, such
 * as `items.item` or `projects.task`. A module indexes and removes only
 * sources that start with its own id and a dot.
 */
export const searchSource = z
  .string()
  .max(100)
  .regex(new RegExp(`^${kebab}(?:\\.${kebab})+$`));

/** The owner part of a source: `items` for `items.item`. */
export function searchSourceOwner(source: string): string {
  return source.split(".", 1)[0] ?? "";
}

/** A document's id within its source, as its owner chose it. */
export const searchDocumentId = z.string().min(1).max(200).refine(noNul);

/** A value to filter on. Filters compare for equality only. */
export const searchAttributeValue = z.union([
  z.string().max(500).refine(noNul),
  z.number(),
  z.null(),
]);

/** Attributes to filter on, such as `{ type: "...", season: 5 }`. */
export const searchAttributes = z
  .record(
    z
      .string()
      .max(64)
      .regex(/^[A-Za-z][A-Za-z0-9_]*$/),
    searchAttributeValue,
  )
  .refine((value) => Object.keys(value).length <= SEARCH_ATTRIBUTES_MAX, {
    message: `at most ${SEARCH_ATTRIBUTES_MAX} attributes`,
  });

/** One document. Indexing it again under the same source and id replaces it. */
export const searchDocument = z.strictObject({
  source: searchSource,
  id: searchDocumentId,
  /**
   * What the document is found by first, such as a title. U+0000, which
   * PostgreSQL cannot store, is dropped, here and in `detail`.
   */
  text: z.string().max(SEARCH_TEXT_MAX),
  /**
   * More to search, such as a description. A document whose `text` holds
   * every word of a query comes before one that needs its `detail` for it.
   */
  detail: z.string().max(SEARCH_TEXT_MAX).optional(),
  attributes: searchAttributes.default({}),
});
export type SearchDocument = z.input<typeof searchDocument>;

export const searchIndexInput = z.array(searchDocument).max(SEARCH_BATCH_MAX);

export const searchRemoveInput = z.strictObject({
  source: searchSource,
  ids: z.array(searchDocumentId).max(SEARCH_BATCH_MAX),
});

export const searchQuery = z.strictObject({
  /**
   * Whole words, word starts and parts of words. A part of one or two
   * characters matches only the start of a word.
   */
  text: z.string().max(SEARCH_QUERY_MAX),
  /** Only documents from these sources; every source when absent. */
  sources: z.array(searchSource).min(1).max(20).optional(),
  /** Only documents whose attributes equal all of these. */
  filters: searchAttributes.optional(),
  /** `nextCursor` of the previous page. Opaque. */
  cursor: z.string().max(1_024).optional(),
  limit: z.number().int().min(1).max(SEARCH_LIMIT_MAX).optional(),
});
export type SearchQuery = z.input<typeof searchQuery>;

export const searchHit = z.object({
  source: searchSource,
  id: searchDocumentId,
});
export type SearchHit = z.infer<typeof searchHit>;

export const searchResult = z.object({
  /** Best first. Ids only: the caller loads the records with its own checks. */
  hits: z.array(searchHit).max(SEARCH_LIMIT_MAX),
  /** Pass as `cursor` for the next page; null on the last page. */
  nextCursor: z.string().max(1_024).nullable(),
});
export type SearchResult = z.infer<typeof searchResult>;

/**
 * What `ctx.capability<Search>("search")` returns. Calls run in the caller's
 * organization, never inside the caller's transaction.
 */
export interface Search {
  /** Adds or replaces documents of the caller's own sources. */
  index(documents: readonly SearchDocument[]): Promise<void>;
  /** Removes documents of one of the caller's own sources. Missing ids are ignored. */
  remove(source: string, ids: readonly string[]): Promise<void>;
  /** Matching documents of the caller's organization, best first. */
  query(query: SearchQuery): Promise<SearchResult>;
}
