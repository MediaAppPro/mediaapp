// The `search` capability and core's PostgreSQL provider (#91, decision 8;
// module contract, sections 10 and 15).
import { randomUUID } from "node:crypto";
import {
  type Cache,
  type ModuleRegistry,
  type RuntimeLogger,
  createModuleContext,
  createModuleRegistry,
  defineModule,
  syncMultiTenant,
  withOrgContext,
} from "@mediaapp/core/host";
import type { Search, SearchDocument } from "@mediaapp/shared";
import { sql } from "drizzle-orm";
import {
  insertBareOrganization,
  type TestDatabase,
  createTestCache,
  createTestDatabase,
} from "./testing.ts";

const quietLog: RuntimeLogger = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
  child: () => quietLog,
};

const news = defineModule({ id: "news" });
const archive = defineModule({ id: "archive" });

describe("search", () => {
  let database: TestDatabase;
  let cache: Cache;
  let registry: ModuleRegistry;
  let orgA: string;
  let orgB: string;

  const searchFor = async (moduleId: string, orgId: string) => {
    const ctx = createModuleContext({
      services: { db: database.client.db, cache },
      registry,
      moduleId,
      orgId,
      log: quietLog,
    });
    const search = await ctx.capability<Search>("search");
    if (!search) throw new Error("search is a required capability");
    return search;
  };

  const doc = (
    id: string,
    text: string,
    attributes: SearchDocument["attributes"] = {},
    source = "news.story",
  ): SearchDocument => ({ source, id, text, attributes });

  /** The ids a query returns, best first. */
  const ids = async (
    search: Search,
    text: string,
    options: Omit<Parameters<Search["query"]>[0], "text"> = {},
  ) => (await search.query({ text, ...options })).hits.map((hit) => hit.id);

  const createOrganization = async (slug: string) => {
    const orgId = randomUUID();
    await withOrgContext(database.client.db, orgId, (tx) =>
      insertBareOrganization(tx, orgId, slug),
    );
    return orgId;
  };

  beforeAll(async () => {
    database = await createTestDatabase();
    cache = await createTestCache();
    await syncMultiTenant(database.client.db, true);
    registry = createModuleRegistry([news, archive]);
    orgA = await createOrganization("alpha");
    orgB = await createOrganization("beta");
  });

  afterAll(async () => {
    cache.disconnect();
    await database.drop();
  });

  it("is a required capability with core's provider by default", async () => {
    expect(registry.provider("search")?.kind).toBe("core");
    // Modules use it without listing it under `uses`.
    expect(await searchFor("news", orgA)).toBeDefined();
  });

  it("stays usable without `uses` when a module replaces core's provider", async () => {
    const replaced = createModuleRegistry([
      news,
      defineModule({ id: "other-search", provides: { search: () => ({}) } }),
    ]);
    for (const moduleId of ["news", "core"]) {
      const ctx = createModuleContext({
        services: { db: database.client.db, cache },
        registry: replaced,
        moduleId,
        orgId: orgA,
        log: quietLog,
      });
      // The replacement is not enabled for the organization, so undefined;
      // the point is that asking is allowed.
      expect(await ctx.capability("search")).toBeUndefined();
    }
  });

  it("finds Arabic text whatever form of alef was typed", async () => {
    const search = await searchFor("news", orgA);
    await search.index([doc("ad-1", "إعلان جديد")]);
    expect(await ids(search, "اعلان")).toEqual(["ad-1"]);
    expect(await ids(search, "أعلان")).toEqual(["ad-1"]);
    expect(await ids(search, "جديد اعلان")).toEqual(["ad-1"]);
  });

  it("finds Arabic text typed with Persian letters or another hamza form", async () => {
    const search = await searchFor("news", orgA);
    const letters = { sources: ["news.letters"] };
    await search.index([
      doc("letters-1", "كتاب الأسبوع", {}, "news.letters"),
      doc("letters-2", "يوم الافتتاح", {}, "news.letters"),
      doc("letters-3", "مسؤول التحرير", {}, "news.letters"),
    ]);
    expect(await ids(search, "کتاب", letters)).toEqual(["letters-1"]);
    expect(await ids(search, "یوم", letters)).toEqual(["letters-2"]);
    expect(await ids(search, "مسوول", letters)).toEqual(["letters-3"]);
    expect(await ids(search, "مسؤول", letters)).toEqual(["letters-3"]);
  });

  it("finds a word from a part of three characters or more inside it", async () => {
    const search = await searchFor("news", orgA);
    await search.index([
      doc("mid-1", "الإعلانات الصباحية"),
      doc("mid-2", "The breakfast show"),
    ]);
    expect(await ids(search, "علانا")).toEqual(["mid-1"]);
    expect(await ids(search, "صباح")).toEqual(["mid-1"]);
    expect(await ids(search, "akfa")).toEqual(["mid-2"]);
    expect(await ids(search, "AKFAST")).toEqual(["mid-2"]);
  });

  it("matches a part of one or two characters only at the start of a word", async () => {
    const search = await searchFor("news", orgA);
    await search.index([
      doc("short-1", "Tower", {}, "news.short"),
      doc("short-2", "Motor", {}, "news.short"),
      doc("short-3", "مدرسة", {}, "news.short"),
      doc("short-4", "حمدان", {}, "news.short"),
    ]);
    const short = { sources: ["news.short"] };
    expect(await ids(search, "to", short)).toEqual(["short-1"]);
    expect(await ids(search, "مد", short)).toEqual(["short-3"]);
    expect(await ids(search, "m", short)).toEqual(["short-2"]);
  });

  it("matches Arabic-Indic digits and Latin digits both ways", async () => {
    const search = await searchFor("news", orgA);
    await search.index([
      doc("digits-1", "Episode 45", {}, "news.digits"),
      doc("digits-2", "الحلقة ٤٥", {}, "news.digits"),
    ]);
    const digits = { sources: ["news.digits"] };
    expect((await ids(search, "٤٥", digits)).sort()).toEqual([
      "digits-1",
      "digits-2",
    ]);
    expect((await ids(search, "45", digits)).sort()).toEqual([
      "digits-1",
      "digits-2",
    ]);
    expect(await ids(search, "۴۵ episode", digits)).toEqual(["digits-1"]);
    expect(await ids(search, "حلقه 45", digits)).toEqual(["digits-2"]);
  });

  it("splits a query into words the way it splits documents", async () => {
    const search = await searchFor("news", orgA);
    await search.index([
      doc("tokens-1", "Version 1.2", {}, "news.tokens"),
      doc("tokens-2", "Release 1.2.3 on example.tv", {}, "news.tokens"),
    ]);
    const tokens = { sources: ["news.tokens"] };
    expect(await ids(search, "Version 1.2", tokens)).toEqual(["tokens-1"]);
    expect((await ids(search, "1.2", tokens)).sort()).toEqual([
      "tokens-1",
      "tokens-2",
    ]);
    expect(await ids(search, "1.2.3", tokens)).toEqual(["tokens-2"]);
    expect(await ids(search, "example.tv", tokens)).toEqual(["tokens-2"]);
    expect(await ids(search, "1.3", tokens)).toEqual([]);
  });

  it("filters by attributes, equality only", async () => {
    const search = await searchFor("news", orgA);
    await search.index([
      doc("filter-1", "Morning magazine", { season: 5, type: "episode" }),
      doc("filter-2", "Morning magazine", { season: 6, type: "episode" }),
      doc("filter-3", "Morning magazine", { season: 5, type: "promo" }),
      doc("filter-4", "Morning magazine", { season: null, type: "clip" }),
    ]);
    expect(
      (await ids(search, "magazine", { filters: { season: 5 } })).sort(),
    ).toEqual(["filter-1", "filter-3"]);
    expect(
      await ids(search, "magazine", {
        filters: { season: 5, type: "promo" },
      }),
    ).toEqual(["filter-3"]);
    expect(
      await ids(search, "magazine", { filters: { season: null } }),
    ).toEqual(["filter-4"]);
    expect(await ids(search, "magazine", { filters: { season: "5" } })).toEqual(
      [],
    );
  });

  it("limits a query to the sources asked for", async () => {
    const search = await searchFor("news", orgA);
    await search.index([
      doc("src-1", "Harbour report", {}, "news.story"),
      doc("src-2", "Harbour report", {}, "news.note"),
    ]);
    const hits = (
      await search.query({ text: "harbour", sources: ["news.note"] })
    ).hits;
    expect(hits).toEqual([{ source: "news.note", id: "src-2" }]);
    expect(await ids(search, "harbour")).toHaveLength(2);
  });

  it("never returns another organization's documents", async () => {
    const inA = await searchFor("news", orgA);
    const inB = await searchFor("news", orgB);
    await inA.index([doc("org-1", "Lighthouse keeper")]);
    await inB.index([doc("org-2", "Lighthouse keeper")]);
    expect(await ids(inA, "lighthouse")).toEqual(["org-1"]);
    expect(await ids(inB, "lighthouse")).toEqual(["org-2"]);

    // The same source and id in two organizations are two documents.
    await inB.index([doc("org-1", "Lighthouse in beta")]);
    await inB.remove("news.story", ["org-1"]);
    expect(await ids(inA, "lighthouse")).toEqual(["org-1"]);

    const rows = await withOrgContext(database.client.db, orgA, (tx) =>
      tx.execute<{ org_id: string }>(
        sql`select org_id from core.search_documents`,
      ),
    );
    expect(rows.rows.every((row) => row.org_id === orgA)).toBe(true);
  });

  it("keeps rows out of reach outside an organization's transaction", async () => {
    const { rows } = await database.client.db.execute<{ n: string }>(
      sql`select count(*)::text as n from core.search_documents`,
    );
    expect(rows[0]?.n).toBe("0");
  });

  it("lets a module index and remove only its own sources", async () => {
    const search = await searchFor("news", orgA);
    await expect(
      search.index([doc("own-1", "Not mine", {}, "archive.asset")]),
    ).rejects.toThrow(/archive\.asset/);
    await expect(search.remove("archive.asset", ["own-1"])).rejects.toThrow(
      /archive\.asset/,
    );
    // Core's own sources are core's alone.
    await expect(
      search.index([doc("own-2", "Not mine", {}, "items.item")]),
    ).rejects.toThrow(/items\.item/);
    // A source must be "<owner>.<kind>", not the bare module id or a look-alike.
    await expect(
      search.index([doc("own-3", "Not mine", {}, "newsroom.story")]),
    ).rejects.toThrow(/newsroom\.story/);

    const other = await searchFor("archive", orgA);
    await other.index([doc("own-4", "Archive reel", {}, "archive.asset")]);
    // Another module may find it: the caller checks permissions on the record.
    expect(await ids(search, "reel")).toEqual(["own-4"]);
    await other.remove("archive.asset", ["own-4"]);
    expect(await ids(search, "reel")).toEqual([]);
  });

  it("lets core index its own sources", async () => {
    const search = await searchFor("core", orgA);
    await search.index([doc("core-1", "Quarterly bulletin", {}, "items.item")]);
    expect(await ids(search, "bulletin")).toEqual(["core-1"]);
    await search.remove("items.item", ["core-1"]);
    expect(await ids(search, "bulletin")).toEqual([]);
  });

  it("replaces a document indexed again under the same id", async () => {
    const search = await searchFor("news", orgA);
    await search.index([doc("again-1", "Original zeppelin", { v: 1 })]);
    await search.index([doc("again-1", "Renamed dirigible", { v: 2 })]);
    expect(await ids(search, "zeppelin")).toEqual([]);
    expect(await ids(search, "dirigible")).toEqual(["again-1"]);
    expect(await ids(search, "dirigible", { filters: { v: 1 } })).toEqual([]);

    // The same id twice in one call: the last one wins.
    await search.index([
      doc("again-2", "First carousel"),
      doc("again-2", "Second carousel"),
    ]);
    expect(await ids(search, "carousel second")).toEqual(["again-2"]);
    expect(await ids(search, "carousel first")).toEqual([]);
  });

  it("ranks whole words before parts of words", async () => {
    const search = await searchFor("news", orgA);
    await search.index([
      doc("rank-1", "Airport arrivals", {}, "news.rank"),
      doc("rank-2", "Port arrivals", {}, "news.rank"),
    ]);
    expect(await ids(search, "port", { sources: ["news.rank"] })).toEqual([
      "rank-2",
      "rank-1",
    ]);
  });

  it("finds a document by its detail, below every document found by its text", async () => {
    const search = await searchFor("news", orgA);
    const source = "news.detail";
    const detailed = (id: string, text: string, detail: string) => ({
      ...doc(id, text, {}, source),
      detail,
    });
    await search.index([
      detailed("both", "Glacier crossing", "A glacier in summer"),
      detailed("detail", "Mountain film", "The glacier, the glacier, glacier"),
      // Only part of a word, in the text: still before a whole word below it.
      detailed("part", "Subglacier lakes", ""),
      detailed("split", "Glacier road", "Filmed in winter"),
      detailed("arabic", "فيلم الجبل", "إعلان عن الرحلة"),
    ]);
    const find = (text: string) => ids(search, text, { sources: [source] });
    const found = await find("glacier");
    expect(found.at(-1)).toBe("detail");
    expect(new Set(found)).toEqual(
      new Set(["both", "split", "part", "detail"]),
    );
    // One word in the text and the other in the detail.
    expect(await find("glacier winter")).toEqual(["split"]);
    // Word starts, parts of words and Arabic forms, as in the text.
    expect(await find("wint")).toEqual(["split"]);
    expect(await find("inter")).toEqual(["split"]);
    expect(await find("اعلان")).toEqual(["arabic"]);

    // The pages follow the same order, over the step from text to detail.
    const paged: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await search.query({
        text: "glacier",
        sources: [source],
        limit: 1,
        ...(cursor === undefined ? {} : { cursor }),
      });
      paged.push(...page.hits.map((hit) => hit.id));
      cursor = page.nextCursor ?? undefined;
    } while (cursor !== undefined && paged.length < 10);
    expect(paged).toEqual(found);

    // Indexed again without a detail, it is no longer found by the old one.
    await search.index([doc("split", "Glacier road", {}, source)]);
    expect(await find("winter")).toEqual([]);
  });

  it("pages through results with a cursor, best first and without repeats", async () => {
    const search = await searchFor("news", orgA);
    const names = Array.from({ length: 7 }, (_, i) => `page-${i}`);
    await search.index(
      names.map((name) => doc(name, `Satellite feed ${name}`, {}, "news.page")),
    );
    const seen: string[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 10; page += 1) {
      const result = await search.query({
        text: "satellite",
        sources: ["news.page"],
        limit: 3,
        ...(cursor === undefined ? {} : { cursor }),
      });
      seen.push(...result.hits.map((hit) => hit.id));
      if (result.nextCursor === null) break;
      cursor = result.nextCursor;
    }
    expect(seen).toHaveLength(7);
    expect(new Set(seen)).toEqual(new Set(names));
  });

  it("returns nothing for text with no letters or digits", async () => {
    const search = await searchFor("news", orgA);
    expect(await search.query({ text: "  !? " })).toEqual({
      hits: [],
      nextCursor: null,
    });
  });

  it("drops U+0000 from text and refuses it where it cannot be dropped", async () => {
    const search = await searchFor("news", orgA);
    await search.index([doc("nul-1", "Clip\u0000board")]);
    expect(await ids(search, "clipboard")).toEqual(["nul-1"]);
    expect(await ids(search, "clip\u0000board")).toEqual(["nul-1"]);
    await expect(search.index([doc("nul\u0000", "Clip")])).rejects.toThrow();
    await expect(
      search.index([doc("nul-2", "Clip", { type: "a\u0000" })]),
    ).rejects.toThrow();
    await expect(
      search.query({ text: "clip", filters: { type: "a\u0000" } }),
    ).rejects.toThrow();
  });

  it("refuses input beyond its bounds", async () => {
    const search = await searchFor("news", orgA);
    await expect(
      search.query({ text: "satellite", limit: 101 }),
    ).rejects.toThrow();
    await expect(
      search.query({ text: "satellite", cursor: "not a cursor" }),
    ).rejects.toThrow();
    await expect(
      search.index([doc("big-1", "x".repeat(20_001))]),
    ).rejects.toThrow();
  });
});
