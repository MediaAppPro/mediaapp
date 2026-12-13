// Core's default provider of the `search` capability: PostgreSQL full-text
// search for whole words and word starts, and `pg_trgm` for parts of words
// (#91, decision 8).
import {
  SEARCH_LIMIT_DEFAULT,
  type Search,
  type SearchHit,
  type SearchQuery,
  type SearchResult,
  normalizeSearchText,
  searchIndexInput,
  searchQuery,
  searchRemoveInput,
  searchSourceOwner,
} from "@mediaapp/shared";
import { type SQL, and, eq, inArray, sql } from "drizzle-orm";
import { searchDocuments } from "../db/schema.ts";
import { CoreError } from "../errors.ts";
import type { CapabilityCaller, ModuleContext } from "../modules/manifest.ts";
import { currentTransaction } from "../modules/outbox.ts";

/**
 * Source owners that are core's: its own, and the capabilities core provides
 * whose records it indexes, such as `items`. A module never writes them, even
 * one whose id matches.
 */
export const CORE_SEARCH_OWNERS: readonly string[] = ["core", "items"];

/** Parts of words shorter than this match only the start of a word. */
const TRIGRAM_MIN = 3;

/** Whether `caller` may index and remove documents of `source`. */
function mayWrite(caller: CapabilityCaller, source: string): boolean {
  const owner = searchSourceOwner(source);
  return caller.moduleId === "core"
    ? CORE_SEARCH_OWNERS.includes(owner)
    : owner === caller.moduleId && !CORE_SEARCH_OWNERS.includes(owner);
}

function checkWrite(caller: CapabilityCaller, source: string): void {
  if (!mayWrite(caller, source)) {
    throw new Error(
      `"${caller.moduleId}" may not index or remove documents of source "${source}"; a caller writes only sources that start with its own id and a dot`,
    );
  }
}

function checkNoTransaction(ctx: ModuleContext): void {
  if (currentTransaction(ctx.org.id)) {
    throw new Error(
      "search must not be called inside ctx.db.tx; call it before or after the transaction",
    );
  }
}

/** Where the previous page ended: rank, similarity, source and id. */
type Cursor = [rank: number, similarity: number, source: string, id: string];

function encodeCursor(cursor: Cursor): string {
  return Buffer.from(JSON.stringify(cursor)).toString("base64url");
}

function isCursor(value: unknown): value is Cursor {
  return (
    Array.isArray(value) &&
    value.length === 4 &&
    Number.isFinite(value[0]) &&
    Number.isFinite(value[1]) &&
    typeof value[2] === "string" &&
    typeof value[3] === "string"
  );
}

function decodeCursor(cursor: string): Cursor {
  let value: unknown;
  try {
    value = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
  } catch {
    value = undefined;
  }
  if (!isCursor(value)) {
    throw new CoreError("error.request.invalid", 400, {
      issues: [{ in: "query", field: "cursor", code: "invalid_format" }],
    });
  }
  return value;
}

/** A word as a prefix query, quoted so `to_tsquery` reads it as one term. */
function prefixTerm(word: string): string {
  return `'${word.replaceAll("\\", "\\\\").replaceAll("'", "''")}':*`;
}

/** `%word%` for ILIKE, with its wildcards taken literally. */
function containsPattern(word: string): string {
  return `%${word.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

/** Builds the provider for one caller, in the caller's organization. */
export function createPostgresSearch(
  ctx: ModuleContext,
  caller: CapabilityCaller,
): Search {
  return {
    async index(documents) {
      const parsed = searchIndexInput.parse(documents);
      for (const { source } of parsed) checkWrite(caller, source);
      checkNoTransaction(ctx);
      if (parsed.length === 0) return;
      // One row per source and id; a later copy in the batch wins.
      const rows = new Map<string, (typeof parsed)[number]>();
      for (const document of parsed) {
        rows.set(`${document.source}\u0000${document.id}`, document);
      }
      await ctx.db.tx((tx) =>
        tx
          .insert(searchDocuments)
          .values(
            [...rows.values()].map((document) => ({
              orgId: ctx.org.id,
              source: document.source,
              id: document.id,
              text: normalizeSearchText(document.text.replaceAll("\u0000", "")),
              attributes: document.attributes,
            })),
          )
          .onConflictDoUpdate({
            target: [
              searchDocuments.orgId,
              searchDocuments.source,
              searchDocuments.id,
            ],
            set: {
              text: sql`excluded.text`,
              attributes: sql`excluded.attributes`,
              updatedAt: sql`now()`,
            },
          }),
      );
    },

    async remove(source, ids) {
      const parsed = searchRemoveInput.parse({ source, ids });
      checkWrite(caller, parsed.source);
      checkNoTransaction(ctx);
      if (parsed.ids.length === 0) return;
      await ctx.db.tx((tx) =>
        tx
          .delete(searchDocuments)
          .where(
            and(
              eq(searchDocuments.orgId, ctx.org.id),
              eq(searchDocuments.source, parsed.source),
              inArray(searchDocuments.id, parsed.ids),
            ),
          ),
      );
    },

    async query(input: SearchQuery): Promise<SearchResult> {
      const query = searchQuery.parse(input);
      const limit = query.limit ?? SEARCH_LIMIT_DEFAULT;
      const after =
        query.cursor === undefined ? undefined : decodeCursor(query.cursor);
      checkNoTransaction(ctx);
      const text = normalizeSearchText(query.text.replaceAll("\u0000", ""));

      const rows = await ctx.db.tx(async (tx) => {
        // PostgreSQL's parser splits the query as it splits documents, so
        // "1.2" and "example.tv" are one word on both sides.
        const parsed = await tx.execute<{ word: string }>(
          sql`select lexeme as word from unnest(to_tsvector('simple', ${text})) order by positions[1]`,
        );
        const words = parsed.rows.map((row) => row.word);
        if (words.length === 0) return [];

        // Every word must match: as a word start through full-text search, or,
        // from three characters on, anywhere in a word through the trigram index.
        const matches = words.map((word) => {
          const start = sql`d.tsv @@ to_tsquery('simple', ${prefixTerm(word)})`;
          return [...word].length >= TRIGRAM_MIN
            ? sql`(${start} or d.text ilike ${containsPattern(word)})`
            : start;
        });
        const conditions: SQL[] = [sql`d.org_id = ${ctx.org.id}`, ...matches];
        if (query.sources) {
          conditions.push(
            sql`d.source in (${sql.join(
              query.sources.map((source) => sql`${source}`),
              sql`, `,
            )})`,
          );
        }
        if (query.filters && Object.keys(query.filters).length > 0) {
          conditions.push(
            sql`d.attributes @> ${JSON.stringify(query.filters)}::jsonb`,
          );
        }
        const anyWord = words.map(prefixTerm).join(" | ");
        const page = after
          ? sql`where m.rank < ${after[0]}::float8
              or (m.rank = ${after[0]}::float8 and (m.sim < ${after[1]}::float8
                or (m.sim = ${after[1]}::float8 and (m.source, m.id) > (${after[2]}, ${after[3]}))))`
          : sql``;

        const result = await tx.execute<{
          source: string;
          id: string;
          rank: number;
          sim: number;
        }>(sql`
          select m.source, m.id, m.rank, m.sim
          from (
            select d.source, d.id,
                   ts_rank(d.tsv, to_tsquery('simple', ${anyWord}))::float8 as rank,
                   word_similarity(${words.join(" ")}, d.text)::float8 as sim
            from core.search_documents d
            where ${sql.join(conditions, sql` and `)}
          ) m
          ${page}
          order by m.rank desc, m.sim desc, m.source, m.id
          limit ${limit + 1}`);
        return result.rows;
      });

      const hits: SearchHit[] = rows
        .slice(0, limit)
        .map(({ source, id }) => ({ source, id }));
      const last = rows[limit - 1];
      return {
        hits,
        nextCursor:
          rows.length > limit && last
            ? encodeCursor([
                Number(last.rank),
                Number(last.sim),
                last.source,
                last.id,
              ])
            : null,
      };
    },
  };
}
