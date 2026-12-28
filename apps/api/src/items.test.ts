// Items in core: the record, programmes and their episode numbering, made
// from, the trash, history, events, permissions and indexing through
// `search` (#91; module contract, section 11).
import { randomBytes, randomUUID } from "node:crypto";
import {
  type Cache,
  type EventEnvelope,
  type ModuleRuntime,
  type RuntimeLogger,
  createModuleContext,
  createModuleRuntime,
  createQueueConnection,
  defineModule,
  itemCatalog,
  openSetup,
  purgeExpiredTrash,
  setModuleEnabled,
  syncMultiTenant,
  withOrgContext,
} from "@mediaapp/core/host";
import {
  DEFAULT_ITEM_TYPES,
  DEFAULT_LINK_KINDS,
  EPISODE_MAX,
  type Item,
  type ItemFilter,
  type ItemInput,
  type Items,
  type Search,
} from "@mediaapp/shared";
import { sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import {
  TEST_ORIGIN,
  type TestDatabase,
  buildTestApp,
  cookiesFrom,
  createTestCache,
  createTestDatabase,
  serviceUrls,
} from "./testing.ts";

const ORIGIN = { origin: TEST_ORIGIN };
const PASSWORD = "correct horse battery";

const received: EventEnvelope[] = [];

/** Receives every item event; core's capability needs no `uses`. */
const watcher = defineModule({
  id: "watcher",
  events: {
    subscribes: Object.fromEntries(
      ["created", "updated", "trashed", "restored", "deleted"].map((verb) => [
        `items.item.${verb}`,
        (_ctx: unknown, event: EventEnvelope) => {
          received.push(event);
        },
      ]),
    ),
  },
});

const quietLog: RuntimeLogger = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
  child: () => quietLog,
};

/** Waits until `check` holds, or fails after a few seconds. */
async function eventually(check: () => boolean | Promise<boolean>) {
  const deadline = Date.now() + 8_000;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error("condition not reached");
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

/** The error a capability call was refused with. */
async function refusal(call: Promise<unknown>) {
  try {
    await call;
  } catch (error) {
    return error as { code: string; status: number; params: object };
  }
  throw new Error("expected the call to be refused");
}

type Role = "owner" | "admin" | "member";

describe("items", () => {
  let database: TestDatabase;
  let cache: Cache;
  let connection: ReturnType<typeof createQueueConnection>;
  let app: FastifyInstance;
  let runtime: ModuleRuntime;
  let orgA: string;
  let orgB: string;
  let owner: { id: string; cookie: string };
  let admin: { id: string; cookie: string };
  let member: { id: string; cookie: string };
  /** Default kind ids of organization A, by key. */
  const kinds: Record<string, string> = {};
  const types: Record<string, string> = {};

  const services = () => ({ db: database.client.db, cache });

  const call = (
    cookie: string,
    method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE",
    url: string,
    payload?: object,
  ) =>
    app.inject({
      method,
      url,
      headers: { ...ORIGIN, cookie },
      ...(payload === undefined ? {} : { payload }),
    });

  /** The capability as a module sees it, acting for a user or for no one. */
  const itemsAs = async (
    user: { id: string; role: Role } | undefined,
    orgId = orgA,
  ) => {
    const ctx = createModuleContext({
      services: services(),
      registry: app.modules,
      moduleId: "watcher",
      orgId,
      log: quietLog,
      ...(user ? { user } : {}),
    });
    const items = await ctx.capability<Items>("items");
    if (!items) throw new Error("items is always present");
    return items;
  };
  const asOwner = () => itemsAs({ id: owner.id, role: "owner" });
  const asMember = () => itemsAs({ id: member.id, role: "member" });

  const create = async (input: ItemInput) => (await asOwner()).create(input);

  /** The id of workspace 0 of organization A, read as core does. */
  const mainWorkspaceId = () =>
    withOrgContext(database.client.db, orgA, async (tx) => {
      await tx.execute(sql`select set_config('app.whole_org', 'on', true)`);
      const { rows } = await tx.execute<{ id: string }>(
        sql`select id from core.workspaces where number = 0`,
      );
      return rows[0]?.id as string;
    });

  const createProgramme = async (
    name: string,
    episodeNumbering?: "per_season" | "across_seasons",
  ) => {
    const response = await call(owner.cookie, "POST", "/api/items/programmes", {
      name,
      ...(episodeNumbering ? { episodeNumbering } : {}),
    });
    expect(response.statusCode).toBe(201);
    return response.json().id as string;
  };

  const eventsOf = (itemId: string) =>
    received.filter((event) => (event.payload as { id: string }).id === itemId);

  const inviteAndJoin = async (email: string, role: Role) => {
    const invitation = await call(
      owner.cookie,
      "POST",
      "/api/organizations/current/invitations",
      { email, role },
    );
    const link = new URLSearchParams(
      new URL(invitation.json().link, "http://app").hash.slice(1),
    );
    const joined = await app.inject({
      method: "POST",
      url: "/api/invitations/accept",
      headers: ORIGIN,
      payload: {
        org: link.get("org"),
        token: link.get("token"),
        name: email,
        password: PASSWORD,
      },
    });
    const cookie = cookiesFrom(joined.headers["set-cookie"]);
    const members = await call(
      owner.cookie,
      "GET",
      "/api/organizations/current/members",
    );
    const found = members
      .json()
      .members.find((m: { email: string }) => m.email === email);
    return { id: found.userId as string, cookie };
  };

  beforeAll(async () => {
    database = await createTestDatabase();
    cache = await createTestCache();
    connection = createQueueConnection(serviceUrls().cacheUrl);
    await syncMultiTenant(database.client.db, true);
    app = buildTestApp(database.client, cache, { multiTenant: true }, {}, [
      watcher,
    ]);
    runtime = createModuleRuntime({
      services: services(),
      registry: app.modules,
      connection,
      log: quietLog,
      prefix: `test-${randomBytes(6).toString("hex")}`,
      pollMs: 20,
    });
    runtime.start();

    const setup = await app.inject({
      method: "POST",
      url: "/api/setup",
      headers: ORIGIN,
      payload: {
        token: await openSetup(database.client.db),
        email: "owner@example.com",
        name: "Owner",
        password: PASSWORD,
        organization: { name: "Alpha", slug: "alpha" },
      },
    });
    orgA = setup.json().orgId;
    owner = {
      id: setup.json().userId,
      cookie: cookiesFrom(setup.headers["set-cookie"]),
    };
    admin = await inviteAndJoin("admin@example.com", "admin");
    member = await inviteAndJoin("member@example.com", "member");

    const created = await call(owner.cookie, "POST", "/api/organizations", {
      name: "Beta",
      slug: "beta",
    });
    orgB = created.json().orgId;
    // Back to the first organization for the owner's requests.
    await call(owner.cookie, "POST", "/api/session/organization", {
      orgId: orgA,
    });

    await setModuleEnabled(services(), app.modules, orgA, "watcher", true);
    await setModuleEnabled(services(), app.modules, orgB, "watcher", true);

    for (const entry of (
      await call(owner.cookie, "GET", "/api/items/kinds")
    ).json().entries) {
      kinds[entry.key] = entry.id;
    }
    for (const entry of (
      await call(owner.cookie, "GET", "/api/items/types")
    ).json().entries) {
      types[entry.key] = entry.id;
    }
  });

  afterAll(async () => {
    await runtime.close();
    await app.close();
    connection.disconnect();
    cache.disconnect();
    await database.drop();
  });

  describe("defaults", () => {
    it("gives a new organization the default types and kinds, in order", async () => {
      const typesList = (
        await call(owner.cookie, "GET", "/api/items/types")
      ).json().entries;
      expect(typesList.map((e: { key: string }) => e.key)).toEqual([
        ...DEFAULT_ITEM_TYPES,
      ]);
      expect(typesList.every((e: { name: unknown }) => e.name === null)).toBe(
        true,
      );
      const kindsList = (
        await call(owner.cookie, "GET", "/api/items/kinds")
      ).json().entries;
      expect(kindsList.map((e: { key: string }) => e.key)).toEqual([
        ...DEFAULT_LINK_KINDS,
      ]);
    });

    it("gives an organization created later its own defaults", async () => {
      const { rows } = await withOrgContext(database.client.db, orgB, (tx) =>
        tx.execute<{ types: number; kinds: number }>(
          sql`select (select count(*)::int from core.item_types) as types,
                     (select count(*)::int from core.item_link_kinds) as kinds`,
        ),
      );
      expect(rows[0]).toEqual({ types: 6, kinds: 5 });
    });

    it("lets an owner add, rename, archive and reorder types, and a member only read them", async () => {
      const added = await call(owner.cookie, "POST", "/api/items/types", {
        name: "Trailer",
      });
      expect(added.statusCode).toBe(201);
      expect(added.json()).toMatchObject({ key: null, name: "Trailer" });
      const again = await call(owner.cookie, "POST", "/api/items/types", {
        name: " trailer ",
      });
      expect(again.json().code).toBe("error.item_type.name_taken");

      const id = added.json().id;
      const archived = await call(
        owner.cookie,
        "PATCH",
        `/api/items/types/${id}`,
        { archived: true },
      );
      expect(archived.json().archivedAt).not.toBeNull();
      const archivedType = await refusal(
        create({ title: "With an archived type", typeId: id }),
      );
      expect(archivedType.code).toBe("error.item.type_archived");

      const ids = (await call(owner.cookie, "GET", "/api/items/types"))
        .json()
        .entries.map((e: { id: string }) => e.id)
        .reverse();
      const reordered = await call(
        owner.cookie,
        "PUT",
        "/api/items/types/order",
        { ids },
      );
      expect(reordered.statusCode).toBe(200);
      expect(reordered.json().entries.map((e: { id: string }) => e.id)).toEqual(
        ids,
      );
      const partial = await call(
        owner.cookie,
        "PUT",
        "/api/items/types/order",
        { ids: ids.slice(1) },
      );
      expect(partial.json().code).toBe("error.item_type.order_mismatch");

      const byMember = await call(member.cookie, "POST", "/api/items/types", {
        name: "Short",
      });
      expect(byMember.statusCode).toBe(403);
      expect(
        (await call(member.cookie, "GET", "/api/items/kinds")).statusCode,
      ).toBe(200);
    });
  });

  describe("made from", () => {
    it("refuses B from A when A is made from B", async () => {
      const a = await create({ title: "A" });
      const b = await create({
        title: "B",
        madeFromId: a.id,
        madeFromKindId: kinds.cut,
      });
      const cycle = await refusal(
        (await asOwner()).update(a.id, {
          madeFromId: b.id,
          madeFromKindId: kinds.version,
        }),
      );
      expect(cycle.code).toBe("error.item.cycle");
    });

    it("refuses a cycle three steps long, and an item made from itself", async () => {
      const items = await asOwner();
      const a = await items.create({ title: "A3" });
      const b = await items.create({
        title: "B3",
        madeFromId: a.id,
        madeFromKindId: kinds.cut,
      });
      const c = await items.create({
        title: "C3",
        madeFromId: b.id,
        madeFromKindId: kinds.teaser,
      });
      const patch = { madeFromId: c.id, madeFromKindId: kinds.cut };
      expect((await refusal(items.update(a.id, patch))).code).toBe(
        "error.item.cycle",
      );
      expect(
        (
          await refusal(
            items.update(a.id, { madeFromId: a.id, madeFromKindId: kinds.cut }),
          )
        ).code,
      ).toBe("error.item.cycle");
    });

    it("lets only one of two simultaneous opposite links through", async () => {
      const items = await asOwner();
      for (let round = 0; round < 5; round += 1) {
        const a = await items.create({ title: `Race A${round}` });
        const b = await items.create({ title: `Race B${round}` });
        const results = await Promise.allSettled([
          items.update(a.id, { madeFromId: b.id, madeFromKindId: kinds.cut }),
          items.update(b.id, { madeFromId: a.id, madeFromKindId: kinds.cut }),
        ]);
        expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
        const rejected = results.find((r) => r.status === "rejected");
        expect((rejected as PromiseRejectedResult).reason.code).toBe(
          "error.item.cycle",
        );
      }
    });

    it("refuses a source in another organization", async () => {
      const other = await (
        await itemsAs({ id: owner.id, role: "owner" }, orgB)
      ).create({ title: "Elsewhere" });
      const refused = await refusal(
        create({
          title: "From elsewhere",
          madeFromId: other.id,
          madeFromKindId: kinds.cut,
        }),
      );
      expect(refused.code).toBe("error.item.source_not_found");
    });

    it("refuses a source in the trash", async () => {
      const source = await create({ title: "Trashed source" });
      expect(
        (await call(owner.cookie, "POST", `/api/items/${source.id}/trash`))
          .statusCode,
      ).toBe(200);
      const refused = await refusal(
        create({
          title: "From the trash",
          madeFromId: source.id,
          madeFromKindId: kinds.cut,
        }),
      );
      expect(refused.code).toBe("error.item.source_trashed");
    });

    it("needs a kind with a source, and a source with a kind", async () => {
      const source = await create({ title: "Needs a kind" });
      expect(
        (await refusal(create({ title: "No kind", madeFromId: source.id })))
          .code,
      ).toBe("error.item.kind_required");
      expect(
        (
          await refusal(
            create({ title: "No source", madeFromKindId: kinds.cut }),
          )
        ).code,
      ).toBe("error.item.kind_without_source");
    });

    it("shows the lineage at every depth, and lists what was made from an item", async () => {
      const items = await asOwner();
      const root = await items.create({ title: "Root" });
      const cut = await items.create({
        title: "Cut",
        madeFromId: root.id,
        madeFromKindId: kinds.cut,
      });
      const vertical = await items.create({
        title: "Vertical",
        madeFromId: cut.id,
        madeFromKindId: kinds.version,
      });

      const lineage = await items.lineage(vertical.id);
      expect(
        lineage.sources.map(({ id, depth, kindId }) => [id, depth, kindId]),
      ).toEqual([
        [cut.id, 1, kinds.version],
        [root.id, 2, kinds.cut],
      ]);
      const fromRoot = await items.lineage(root.id);
      expect(fromRoot.sources).toEqual([]);
      expect(fromRoot.derived.map(({ id, depth }) => [id, depth])).toEqual([
        [cut.id, 1],
        [vertical.id, 2],
      ]);

      const listed = await items.list({ madeFromId: root.id });
      expect(listed.items.map(({ id, depth }) => [id, depth]).sort()).toEqual(
        [
          [cut.id, 1],
          [vertical.id, 2],
        ].sort(),
      );
      const noSource = await items.list({ hasNoSource: true, limit: 100 });
      expect(noSource.items.some((item) => item.id === root.id)).toBe(true);
      expect(noSource.items.some((item) => item.id === cut.id)).toBe(false);
      const byKind = await items.list({ madeFromKindId: kinds.version });
      expect(byKind.items.map((item) => item.id)).toContain(vertical.id);
      expect(byKind.items.map((item) => item.id)).not.toContain(cut.id);
    });

    it("keeps the id of a source removed for good, shown as deleted", async () => {
      const items = await asOwner();
      const source = await items.create({ title: "Gone" });
      const child = await items.create({
        title: "Survivor",
        madeFromId: source.id,
        madeFromKindId: kinds.cut,
      });
      await call(owner.cookie, "POST", `/api/items/${source.id}/trash`);
      expect(
        (await call(owner.cookie, "DELETE", `/api/items/${source.id}`))
          .statusCode,
      ).toBe(204);
      const lineage = await items.lineage(child.id);
      expect(lineage.item.madeFromId).toBe(source.id);
      expect(lineage.sources).toEqual([
        { id: source.id, depth: 1, kindId: kinds.cut, item: null },
      ]);
    });
  });

  describe("episode numbers", () => {
    it("restarts each season under per_season", async () => {
      const programmeId = await createProgramme("The Morning Magazine");
      await create({ title: "S4E45", programmeId, season: 4, episode: 45 });
      const first = await create({
        title: "S5E45",
        programmeId,
        season: 5,
        episode: 45,
      });
      const taken = await refusal(
        create({ title: "S5E45 again", programmeId, season: 5, episode: 45 }),
      );
      expect(taken.code).toBe("error.item.episode_taken");
      expect(taken.params).toEqual({ episode: 45, itemId: first.id });
    });

    it("gives a number to one of several simultaneous creations", async () => {
      const programmeId = await createProgramme("Simultaneous");
      const items = await asOwner();
      const results = await Promise.allSettled(
        Array.from({ length: 5 }, (_, i) =>
          items.create({ title: `Race ${i}`, programmeId, episode: 9 }),
        ),
      );
      const created = results.flatMap((r) =>
        r.status === "fulfilled" ? [r.value] : [],
      );
      expect(created).toHaveLength(1);
      for (const result of results) {
        if (result.status === "rejected") {
          expect(result.reason.code).toBe("error.item.episode_taken");
          expect(result.reason.params).toEqual({
            episode: 9,
            itemId: created[0]?.id,
          });
        }
      }
    });

    it("numbers episodes without a season among themselves under per_season", async () => {
      const programmeId = await createProgramme("Daily");
      await create({ title: "E7", programmeId, episode: 7 });
      await create({ title: "S1E7", programmeId, season: 1, episode: 7 });
      expect(
        (await refusal(create({ title: "E7 again", programmeId, episode: 7 })))
          .code,
      ).toBe("error.item.episode_taken");
    });

    it("continues across seasons under across_seasons", async () => {
      const programmeId = await createProgramme("Long Run", "across_seasons");
      const first = await create({
        title: "S4E45",
        programmeId,
        season: 4,
        episode: 45,
      });
      const taken = await refusal(
        create({ title: "S5E45", programmeId, season: 5, episode: 45 }),
      );
      expect(taken.code).toBe("error.item.episode_taken");
      expect(taken.params).toEqual({ episode: 45, itemId: first.id });
    });

    it("refuses a change to across_seasons that would clash, listing the items", async () => {
      const programmeId = await createProgramme("Clashing");
      const a = await create({
        title: "S4E45",
        programmeId,
        season: 4,
        episode: 45,
      });
      const b = await create({
        title: "S5E45",
        programmeId,
        season: 5,
        episode: 45,
      });
      const response = await call(
        owner.cookie,
        "PATCH",
        `/api/items/programmes/${programmeId}`,
        { episodeNumbering: "across_seasons" },
      );
      expect(response.statusCode).toBe(409);
      expect(response.json()).toEqual({
        code: "error.programme.numbering_clash",
        params: { clashes: [{ episode: 45, itemIds: [a.id, b.id] }] },
      });
      const unchanged = await call(
        owner.cookie,
        "GET",
        `/api/items/programmes/${programmeId}`,
      );
      expect(unchanged.json().episodeNumbering).toBe("per_season");
    });

    it("changes the numbering while its items are edited, without a deadlock", async () => {
      const programmeId = await createProgramme("Busy");
      const items = await asOwner();
      const numbered = await Promise.all(
        [1, 2, 3].map((episode) =>
          create({ title: `Busy ${episode}`, programmeId, season: 1, episode }),
        ),
      );
      for (const [round, numbering] of [
        "across_seasons",
        "per_season",
        "across_seasons",
        "per_season",
      ].entries()) {
        const [setting, ...edits] = await Promise.all([
          call(owner.cookie, "PATCH", `/api/items/programmes/${programmeId}`, {
            episodeNumbering: numbering,
          }),
          ...numbered.map((item) =>
            items.update(item.id, { title: `${item.title} ${round}` }),
          ),
        ]);
        expect(setting.statusCode).toBe(200);
        expect(edits).toHaveLength(numbered.length);
      }
    });

    it("takes the link lock for a numbering change, as for a link to a source", async () => {
      // A numbering change locks the programme's numbered items; a link locks
      // its item, then its source. Both take the organization's link lock
      // first, so neither holds a row the other waits on.
      const programmeId = await createProgramme("Linked Numbers");
      const items = await asOwner();
      const a = await create({ title: "E1", programmeId, episode: 1 });
      const b = await create({ title: "E2", programmeId, episode: 2 });
      let calls: Promise<unknown>[] = [];
      // The test's pool is small: the lock is held, and the waiters counted,
      // on one connection.
      await withOrgContext(database.client.db, orgA, async (tx) => {
        await tx.execute(
          sql`select pg_advisory_xact_lock(hashtextextended(${`core.items.made_from:${orgA}`}, 0))`,
        );
        const waiting = async () => {
          const { rows } = await tx.execute<{ n: number }>(sql`
            select count(*)::int as n from pg_locks
            where locktype = 'advisory' and not granted
              and database = (select oid from pg_database
                              where datname = current_database())`);
          return rows[0]?.n ?? 0;
        };
        calls = [
          call(owner.cookie, "PATCH", `/api/items/programmes/${programmeId}`, {
            episodeNumbering: "across_seasons",
          }),
          items.update(b.id, { madeFromId: a.id, madeFromKindId: kinds.cut }),
          items.create({
            title: "Cut of E1",
            programmeId,
            madeFromId: a.id,
            madeFromKindId: kinds.cut,
          }),
        ];
        await eventually(async () => (await waiting()) === calls.length);
      });
      const [setting, linked, made] = (await Promise.all(calls)) as [
        { statusCode: number },
        Item,
        Item,
      ];
      expect(setting.statusCode).toBe(200);
      expect(linked.madeFromId).toBe(a.id);
      expect(linked.episode).toBeNull();
      expect(made.madeFromId).toBe(a.id);
    });

    it("allows the change when nothing clashes, and numbers by the new setting", async () => {
      const programmeId = await createProgramme("Switching");
      await create({ title: "S1E1", programmeId, season: 1, episode: 1 });
      await create({ title: "S2E2", programmeId, season: 2, episode: 2 });
      const response = await call(
        owner.cookie,
        "PATCH",
        `/api/items/programmes/${programmeId}`,
        { episodeNumbering: "across_seasons" },
      );
      expect(response.statusCode).toBe(200);
      expect(response.json().episodeNumbering).toBe("across_seasons");
      expect(
        (
          await refusal(
            create({ title: "S3E1", programmeId, season: 3, episode: 1 }),
          )
        ).code,
      ).toBe("error.item.episode_taken");
    });

    it("frees the number of a trashed item, and refuses to restore it while the number is taken", async () => {
      const programmeId = await createProgramme("Trash Numbers");
      const a = await create({ title: "E10", programmeId, episode: 10 });
      await call(owner.cookie, "POST", `/api/items/${a.id}/trash`);
      const b = await create({ title: "E10 anew", programmeId, episode: 10 });
      const restore = await call(
        owner.cookie,
        "POST",
        `/api/items/${a.id}/restore`,
      );
      expect(restore.statusCode).toBe(409);
      expect(restore.json()).toEqual({
        code: "error.item.episode_taken",
        params: { episode: 10, itemId: b.id },
      });
    });

    it("allows season and episode only with a programme and no source", async () => {
      const programmeId = await createProgramme("Rules");
      expect(
        (await refusal(create({ title: "No programme", season: 1 }))).code,
      ).toBe("error.item.numbering_not_allowed");
      const source = await create({ title: "Source" });
      expect(
        (
          await refusal(
            create({
              title: "With a source",
              programmeId,
              episode: 3,
              madeFromId: source.id,
              madeFromKindId: kinds.cut,
            }),
          )
        ).code,
      ).toBe("error.item.numbering_not_allowed");

      // Setting a source clears them.
      const numbered = await create({
        title: "Numbered",
        programmeId,
        season: 2,
        episode: 4,
      });
      const linked = await (
        await asOwner()
      ).update(numbered.id, {
        madeFromId: source.id,
        madeFromKindId: kinds.teaser,
      });
      expect(linked).toMatchObject({
        programmeId,
        season: null,
        episode: null,
        madeFromId: source.id,
      });
    });
  });

  describe("trash", () => {
    it("lets a member trash and restore an item they created, not another's", async () => {
      const own = await call(member.cookie, "POST", "/api/items", {
        title: "Mine",
      });
      expect(own.statusCode).toBe(201);
      const id = own.json().id;
      const trashed = await call(
        member.cookie,
        "POST",
        `/api/items/${id}/trash`,
      );
      expect(trashed.statusCode).toBe(200);
      expect(trashed.json().trashedAt).not.toBeNull();
      const restored = await call(
        member.cookie,
        "POST",
        `/api/items/${id}/restore`,
      );
      expect(restored.json().trashedAt).toBeNull();

      const others = await create({ title: "The owner's" });
      const refused = await call(
        member.cookie,
        "POST",
        `/api/items/${others.id}/trash`,
      );
      expect(refused.statusCode).toBe(403);
      expect(refused.json().code).toBe("error.permission.denied");
      // An admin may trash any item.
      expect(
        (await call(admin.cookie, "POST", `/api/items/${others.id}/trash`))
          .statusCode,
      ).toBe(200);
    });

    it("lets only an owner or admin remove an item for good", async () => {
      const own = await call(member.cookie, "POST", "/api/items", {
        title: "Mine to remove",
      });
      const id = own.json().id;
      await call(member.cookie, "POST", `/api/items/${id}/trash`);
      const refused = await call(member.cookie, "DELETE", `/api/items/${id}`);
      expect(refused.statusCode).toBe(403);
      expect(
        (await call(admin.cookie, "DELETE", `/api/items/${id}`)).statusCode,
      ).toBe(204);
      expect(
        (await call(owner.cookie, "GET", `/api/items/${id}`)).statusCode,
      ).toBe(404);
    });

    it("removes only items in the trash", async () => {
      const item = await create({ title: "Not trashed" });
      const response = await call(
        owner.cookie,
        "DELETE",
        `/api/items/${item.id}`,
      );
      expect(response.statusCode).toBe(409);
      expect(response.json().code).toBe("error.item.not_trashed");
    });

    it("keeps trashed items out of the list and in the trash view", async () => {
      const item = await create({ title: "Trash view" });
      await call(owner.cookie, "POST", `/api/items/${item.id}/trash`);
      const list = await call(owner.cookie, "GET", "/api/items?limit=100");
      expect(
        list.json().items.some((i: { id: string }) => i.id === item.id),
      ).toBe(false);
      const trash = await call(owner.cookie, "GET", "/api/items/trash");
      expect(
        trash.json().items.some((i: { id: string }) => i.id === item.id),
      ).toBe(true);
    });

    it("empties the trash of items trashed more than 30 days ago", async () => {
      const old = await create({ title: "Long trashed" });
      const recent = await create({ title: "Just trashed" });
      for (const { id } of [old, recent]) {
        await call(owner.cookie, "POST", `/api/items/${id}/trash`);
      }
      await withOrgContext(database.client.db, orgA, (tx) =>
        tx.execute(
          sql`update core.items set trashed_at = now() - interval '31 days' where id = ${old.id}`,
        ),
      );
      expect(await purgeExpiredTrash(database.client.db)).toBe(1);
      const found = await (await asOwner()).get([old.id, recent.id]);
      expect(found.missing).toEqual([old.id]);
      expect(found.items.map((item) => item.id)).toEqual([recent.id]);
      await eventually(() =>
        eventsOf(old.id).some((e) => e.name === "items.item.deleted"),
      );
      const deleted = eventsOf(old.id).find(
        (e) => e.name === "items.item.deleted",
      );
      expect(deleted?.actor).toEqual({ type: "system" });
    });
  });

  describe("history and events", () => {
    it("writes one history row per change, with old and new values", async () => {
      const item = await create({ title: "First title" });
      await (
        await asOwner()
      ).update(item.id, { title: "Second title", typeId: types.reel });
      const response = await call(
        owner.cookie,
        "GET",
        `/api/items/${item.id}/history`,
      );
      expect(response.statusCode).toBe(200);
      const [update, creation] = response.json().entries;
      expect(update.actorId).toBe(owner.id);
      expect(update.changes).toEqual({
        title: { old: "First title", new: "Second title" },
        typeId: { old: null, new: types.reel },
      });
      expect(creation.changes.title).toEqual({ old: null, new: "First title" });
    });

    it("sets, changes and clears the description, each in the history", async () => {
      const made = await call(owner.cookie, "POST", "/api/items", {
        title: "Described",
        description: "  A walk through the old town.\nWith the archive team. ",
      });
      expect(made.statusCode).toBe(201);
      const item = made.json() as Item;
      const first = "A walk through the old town.\nWith the archive team.";
      expect(item.description).toBe(first);

      const items = await asOwner();
      expect((await items.get([item.id])).items[0]?.description).toBe(first);
      const second = "وصف قصير";
      expect(
        (await items.update(item.id, { description: ` ${second} ` }))
          .description,
      ).toBe(second);
      // Left out, it stays; the same text is no change.
      expect(
        await items.update(item.id, { title: "Described again" }),
      ).toMatchObject({ description: second, version: 3 });
      expect(
        (await items.update(item.id, { description: second })).version,
      ).toBe(3);
      const cleared = await call(
        owner.cookie,
        "PATCH",
        `/api/items/${item.id}`,
        { description: "   " },
      );
      expect(cleared.json()).toMatchObject({ description: null, version: 4 });

      const history = await call(
        owner.cookie,
        "GET",
        `/api/items/${item.id}/history`,
      );
      expect(
        history
          .json()
          .entries.map(
            (entry: { changes: Record<string, unknown> }) =>
              entry.changes["description"],
          ),
      ).toEqual([
        { old: second, new: null },
        undefined,
        { old: first, new: second },
        { old: null, new: first },
      ]);
      await eventually(() => eventsOf(item.id).length >= 4);
      expect(
        eventsOf(item.id).flatMap(
          (event) => (event.payload as { fields?: string[] }).fields ?? [],
        ),
      ).toEqual(expect.arrayContaining(["description", "title"]));
    });

    it("stores no empty description and refuses one that is too long", async () => {
      const items = await asOwner();
      const made = await items.createMany([
        { title: "None" },
        { title: "Null", description: null },
        { title: "Empty", description: "" },
        { title: "Spaces", description: " \n " },
        { title: "Longest", description: ` ${"x".repeat(500)} ` },
      ]);
      expect(made.map((item) => item.description)).toEqual([
        null,
        null,
        null,
        null,
        "x".repeat(500),
      ]);
      for (const description of ["x".repeat(501), "nul\u0000"]) {
        const refused = await call(owner.cookie, "POST", "/api/items", {
          title: "Refused",
          description,
        });
        expect(refused.statusCode).toBe(400);
        expect(refused.json().code).toBe("error.request.invalid");
      }
    });

    it("emits each event once, with the id, programme, season and a growing version", async () => {
      const programmeId = await createProgramme("Events");
      const items = await asOwner();
      const item = await items.create({
        title: "Eventful",
        programmeId,
        season: 2,
        episode: 1,
      });
      // Every event names the item's home workspace.
      const workspaceId = await mainWorkspaceId();
      await items.update(item.id, { title: "Renamed" });
      await call(owner.cookie, "POST", `/api/items/${item.id}/trash`);
      await call(owner.cookie, "POST", `/api/items/${item.id}/restore`);
      await call(owner.cookie, "POST", `/api/items/${item.id}/trash`);
      await call(owner.cookie, "DELETE", `/api/items/${item.id}`);
      await eventually(() => eventsOf(item.id).length >= 6);
      const events = eventsOf(item.id).sort(
        (a, b) =>
          (a.payload as { version: number }).version -
          (b.payload as { version: number }).version,
      );
      expect(events.map((e) => [e.name, e.payload])).toEqual([
        [
          "items.item.created",
          { id: item.id, programmeId, season: 2, workspaceId, version: 1 },
        ],
        [
          "items.item.updated",
          {
            id: item.id,
            programmeId,
            season: 2,
            workspaceId,
            version: 2,
            fields: ["title"],
          },
        ],
        [
          "items.item.trashed",
          { id: item.id, programmeId, season: 2, workspaceId, version: 3 },
        ],
        [
          "items.item.restored",
          { id: item.id, programmeId, season: 2, workspaceId, version: 4 },
        ],
        [
          "items.item.trashed",
          { id: item.id, programmeId, season: 2, workspaceId, version: 5 },
        ],
        [
          "items.item.deleted",
          { id: item.id, programmeId, season: 2, workspaceId, version: 6 },
        ],
      ]);
      expect(events[0]?.actor).toEqual({ type: "user", id: owner.id });
      // Handlers run in the item's home workspace.
      expect(events.map((event) => event.workspaceId)).toEqual(
        Array(6).fill(workspaceId),
      );
    });

    it("emits nothing and writes no history for a refused change", async () => {
      const items = await asOwner();
      const a = await items.create({ title: "Stable" });
      const b = await items.create({
        title: "From stable",
        madeFromId: a.id,
        madeFromKindId: kinds.cut,
      });
      await eventually(() => eventsOf(a.id).length === 1);
      await refusal(
        items.update(a.id, {
          title: "Should not stick",
          madeFromId: b.id,
          madeFromKindId: kinds.cut,
        }),
      );
      await runtime.flush();
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(eventsOf(a.id).map((e) => e.name)).toEqual(["items.item.created"]);
      const history = await call(
        owner.cookie,
        "GET",
        `/api/items/${a.id}/history`,
      );
      expect(history.json().entries).toHaveLength(1);
      expect((await items.get([a.id])).items[0]?.title).toBe("Stable");
    });
  });

  describe("organizations", () => {
    it("never shows another organization's items", async () => {
      const elsewhere = await (
        await itemsAs({ id: owner.id, role: "owner" }, orgB)
      ).create({ title: "Only in beta" });
      const found = await (await asOwner()).get([elsewhere.id]);
      expect(found).toEqual({ items: [], missing: [elsewhere.id] });
      expect(
        (await call(owner.cookie, "GET", `/api/items/${elsewhere.id}`))
          .statusCode,
      ).toBe(404);
      const listed = await call(owner.cookie, "GET", "/api/items?limit=100");
      expect(listed.json().items.some((i: Item) => i.id === elsewhere.id)).toBe(
        false,
      );
    });
  });

  describe("the capability", () => {
    it("reports missing ids instead of throwing", async () => {
      const item = await create({ title: "Present" });
      const absent = randomUUID();
      expect(await (await asMember()).get([item.id, absent])).toMatchObject({
        items: [{ id: item.id, title: "Present" }],
        missing: [absent],
      });
    });

    it("reads without a user, as an event handler or job does, but writes only as one", async () => {
      const item = await create({ title: "Read by a job" });
      const system = await itemsAs(undefined);
      expect((await system.get([item.id])).items).toHaveLength(1);
      expect((await refusal(system.create({ title: "No one" }))).code).toBe(
        "error.permission.denied",
      );
    });

    it("creates many items in one transaction, all or none", async () => {
      const items = await asOwner();
      const created = await items.createMany(
        Array.from({ length: 50 }, (_, i) => ({ title: `Row ${i}` })),
      );
      expect(created).toHaveLength(50);
      const programmeId = await createProgramme("Import");
      const refused = await refusal(
        items.createMany([
          { title: "Row A", programmeId, episode: 1 },
          { title: "Row B", programmeId, episode: 1 },
        ]),
      );
      expect(refused.code).toBe("error.item.episode_taken");
      expect(refused.params).toMatchObject({ episode: 1, index: 1 });
      const listed = await items.list({ programmeId });
      expect(listed.items).toEqual([]);
    });

    it("pages through the list by last update", async () => {
      const items = await asOwner();
      const programmeId = await createProgramme("Paging");
      const made: Item[] = [];
      for (let i = 0; i < 5; i += 1) {
        made.push(await items.create({ title: `Page ${i}`, programmeId }));
      }
      const first = await items.list({ programmeId, limit: 2 });
      expect(first.items.map((i) => i.title)).toEqual(["Page 4", "Page 3"]);
      const second = await items.list(
        { programmeId, limit: 2 },
        first.nextCursor ?? undefined,
      );
      expect(second.items.map((i) => i.title)).toEqual(["Page 2", "Page 1"]);
      const third = await items.list(
        { programmeId, limit: 2 },
        second.nextCursor ?? undefined,
      );
      expect(third.items.map((i) => i.title)).toEqual(["Page 0"]);
      expect(third.nextCursor).toBeNull();
    });
  });

  describe("permissions", () => {
    it("are declared by core and listed in the bootstrap for each role", async () => {
      const permissions = async (cookie: string) =>
        (
          await call(cookie, "GET", "/api/organizations/current/bootstrap")
        ).json().permissions;
      expect(await permissions(member.cookie)).toEqual([
        "items.read",
        "items.create",
        "items.update",
        "items.trash",
        "teams.read",
      ]);
      expect(await permissions(admin.cookie)).toEqual([
        "items.read",
        "items.create",
        "items.update",
        "items.trash",
        "items.delete",
        "items.manage",
        "teams.read",
        "teams.manage",
        "workflows.manage",
      ]);
    });

    it("lets only an owner or admin manage programmes", async () => {
      const refused = await call(
        member.cookie,
        "POST",
        "/api/items/programmes",
        {
          name: "By a member",
        },
      );
      expect(refused.statusCode).toBe(403);
      const created = await call(
        admin.cookie,
        "POST",
        "/api/items/programmes",
        {
          name: "By an admin",
        },
      );
      expect(created.statusCode).toBe(201);
      const duplicate = await call(
        admin.cookie,
        "POST",
        "/api/items/programmes",
        { name: "BY AN ADMIN" },
      );
      expect(duplicate.json().code).toBe("error.programme.name_taken");
    });

    it("refuses requests without a session", async () => {
      const response = await app.inject({ method: "GET", url: "/api/items" });
      expect(response.statusCode).toBe(401);
    });
  });

  describe("search", () => {
    it("indexes items and finds an Arabic title from an unnormalized query", async () => {
      const programmeId = await createProgramme("المجلة الصباحية");
      const item = await create({
        title: "إعلان الحلقة الخامسة",
        programmeId,
        season: 5,
        episode: 45,
      });
      const items = await asOwner();
      await eventually(async () =>
        (await items.list({ text: "اعلان" })).items.some(
          (found) => found.id === item.id,
        ),
      );
      // Filters go to the search provider as attributes.
      expect(
        (
          await items.list({ text: "الحلقه", programmeId, season: 5 })
        ).items.map((found) => found.id),
      ).toEqual([item.id]);
      expect((await items.list({ text: "الحلقه", season: 4 })).items).toEqual(
        [],
      );

      // Through the search capability itself, as a module would.
      const ctx = createModuleContext({
        services: services(),
        registry: app.modules,
        moduleId: "watcher",
        orgId: orgA,
        log: quietLog,
      });
      const search = await ctx.capability<Search>("search");
      const hits = await search?.query({
        text: "الخامسه",
        sources: ["items.item"],
      });
      expect(hits?.hits).toEqual([{ source: "items.item", id: item.id }]);

      await call(owner.cookie, "POST", `/api/items/${item.id}/trash`);
      await eventually(
        async () => (await items.list({ text: "اعلان" })).items.length === 0,
      );
    });

    it("finds an item by its description, below one found by its title", async () => {
      const byDescription = await create({
        title: "Harvest special",
        description: "An evening with the orchestra: the orchestra on stage",
      });
      const byTitle = await create({ title: "Philorchestra" });
      const items = await asOwner();
      const found = async (text: string) =>
        (await items.list({ text })).items.map((item) => item.id);
      await eventually(async () => (await found("orchestra")).length === 2);
      expect(await found("orchestra")).toEqual([byTitle.id, byDescription.id]);
      expect(await found("harvest stage")).toEqual([byDescription.id]);

      await items.update(byDescription.id, { description: null });
      await eventually(async () => (await found("orchestra")).length === 1);
      expect(await found("orchestra")).toEqual([byTitle.id]);
    });

    it("checks the filters on the items too, when the index is behind", async () => {
      const item = await create({
        title: "Behind the index",
        typeId: types["video"],
      });
      const items = await asOwner();
      await eventually(
        async () =>
          (await items.list({ text: "behind", typeId: types["video"] })).items
            .length === 1,
      );
      // Changed without a job, as if its index job had not run yet.
      await withOrgContext(database.client.db, orgA, (tx) =>
        tx.execute(
          sql`update core.items set type_id = ${types["reel"]}::uuid where id = ${item.id}::uuid`,
        ),
      );
      expect(
        (await items.list({ text: "behind", typeId: types["video"] })).items,
      ).toEqual([]);
    });

    describe("with a source filter (#108)", () => {
      let sourceId: string;
      let derived: string[];
      /** Made from nothing; each matches "promo" after every derived item. */
      let standalone: string[];

      const pages = async (filter: ItemFilter) => {
        const items = await asOwner();
        const found: string[][] = [];
        let cursor: string | undefined;
        do {
          const page = await items.list(filter, cursor);
          found.push(page.items.map((item) => item.id));
          cursor = page.nextCursor ?? undefined;
        } while (cursor !== undefined);
        return found;
      };

      beforeAll(async () => {
        const items = await asOwner();
        sourceId = (await create({ title: "The long interview" })).id;
        const made = await items.createMany(
          Array.from({ length: 105 }, (_, n) => ({
            title: `Promo ${n}`,
            madeFromId: sourceId,
            madeFromKindId: kinds["cut"] as string,
          })),
        );
        derived = made.map((item) => item.id);
        const alone = await items.createMany(
          Array.from({ length: 5 }, () => ({ title: "Promotional reel" })),
        );
        standalone = alone.map((item) => item.id);
        await eventually(async () => {
          const found = await pages({ text: "promo", limit: 100 });
          return found.flat().length === 110;
        });
      });

      it("finds the items made from nothing on the first page", async () => {
        const all = (await pages({ text: "promo", limit: 100 })).flat();
        // The case itself: a page of matches without one that passes.
        expect(all.slice(0, 105).sort()).toEqual([...derived].sort());
        const found = await pages({ text: "promo", hasNoSource: true });
        expect(found).toEqual([all.slice(105)]);
        expect([...(found[0] ?? [])].sort()).toEqual([...standalone].sort());
      });

      it("goes on after the page's last item, in the order of the search", async () => {
        const all = (await pages({ text: "promo", limit: 100 })).flat();
        expect(
          await pages({ text: "promo", hasNoSource: true, limit: 2 }),
        ).toEqual([all.slice(105, 107), all.slice(107, 109), all.slice(109)]);
        // Two batches of matches, pages that end inside and across them, and
        // no empty page after the last match although others follow.
        expect(
          await pages({ text: "promo", hasNoSource: false, limit: 35 }),
        ).toEqual([all.slice(0, 35), all.slice(35, 70), all.slice(70, 105)]);
      });

      it("finds what was made from an item behind other matches", async () => {
        const middle = standalone[0] as string;
        const version = await create({
          title: "Promotional reel, shortened for the evening",
          madeFromId: middle,
          madeFromKindId: kinds["cut"] as string,
        });
        const items = await asOwner();
        await eventually(async () =>
          (await items.list({ text: "shortened" })).items.some(
            (item) => item.id === version.id,
          ),
        );
        const page = await items.list({ text: "promo", madeFromId: middle });
        expect(page.items.map(({ id, depth }) => [id, depth])).toEqual([
          [version.id, 1],
        ]);
        expect(page.nextCursor).toBeNull();
        expect(
          (await pages({ text: "promo", madeFromId: sourceId, limit: 35 })).map(
            (one) => one.length,
          ),
        ).toEqual([35, 35, 35]);
        expect(
          await items.list({ text: "promo", madeFromId: version.id }),
        ).toEqual({ items: [], nextCursor: null });
      });

      it("looks through a limited number of matches per request, and says there is more", async () => {
        const last = await create({ title: "Bulkheads" });
        const items = await asOwner();
        await eventually(
          async () => (await items.list({ text: "bulk" })).items.length === 1,
        );
        // Better matches whose items are gone, as when the index is behind.
        await withOrgContext(database.client.db, orgA, (tx) =>
          tx.execute(
            sql`insert into core.search_documents (org_id, source, id, text)
                select ${orgA}::uuid, 'items.item', gen_random_uuid()::text, 'bulk'
                from generate_series(1, 1100)`,
          ),
        );
        const first = await items.list({ text: "bulk", hasNoSource: true });
        expect(first.items).toEqual([]);
        expect(first.nextCursor).not.toBeNull();
        const second = await items.list(
          { text: "bulk", hasNoSource: true },
          first.nextCursor ?? undefined,
        );
        expect(second.items.map((item) => item.id)).toEqual([last.id]);
        expect(second.nextCursor).toBeNull();
      });
    });

    it("refuses U+0000 in titles and names", async () => {
      const items = await asOwner();
      expect((await refusal(items.create({ title: "a\u0000b" }))).code).toBe(
        "error.request.invalid",
      );
      const response = await call(
        owner.cookie,
        "POST",
        "/api/items/programmes",
        {
          name: "a\u0000b",
        },
      );
      expect(response.statusCode).toBe(400);
    });
  });

  // Last in the file: the large programme queues index jobs for over a
  // thousand items, which the search tests above must not wait behind.
  describe("a programme season by season", () => {
    const get = (url: string) => call(owner.cookie, "GET", url);

    /** The next free number the server proposes; no season when omitted. */
    const nextEpisode = async (programmeId: string, season?: number) => {
      const response = await get(
        `/api/items/programmes/${programmeId}/next-episode${
          season === undefined ? "" : `?season=${season}`
        }`,
      );
      expect(response.statusCode).toBe(200);
      return response.json().episode as number | null;
    };

    it("proposes one more than the highest number of the season under per_season", async () => {
      const programmeId = await createProgramme("Season Numbers");
      expect(await nextEpisode(programmeId, 1)).toBe(1);
      expect(await nextEpisode(programmeId)).toBe(1);
      for (const episode of [1, 2, 5]) {
        await create({
          title: `S1E${episode}`,
          programmeId,
          season: 1,
          episode,
        });
      }
      // The gap at 3 and 4 is not filled: the next is after the highest.
      expect(await nextEpisode(programmeId, 1)).toBe(6);
      // Another season, and the items with no season, count on their own.
      expect(await nextEpisode(programmeId, 2)).toBe(1);
      expect(await nextEpisode(programmeId)).toBe(1);
      await create({ title: "E3", programmeId, episode: 3 });
      expect(await nextEpisode(programmeId)).toBe(4);
      expect(await nextEpisode(programmeId, 1)).toBe(6);
      // An item of the season without a number changes nothing.
      await create({ title: "S1 extra", programmeId, season: 1 });
      expect(await nextEpisode(programmeId, 1)).toBe(6);
    });

    it("proposes one more than the highest of the whole programme under across_seasons", async () => {
      const programmeId = await createProgramme(
        "Across Numbers",
        "across_seasons",
      );
      await create({ title: "S1E3", programmeId, season: 1, episode: 3 });
      await create({ title: "S2E7", programmeId, season: 2, episode: 7 });
      expect(await nextEpisode(programmeId, 1)).toBe(8);
      expect(await nextEpisode(programmeId, 3)).toBe(8);
      expect(await nextEpisode(programmeId)).toBe(8);
    });

    it("follows a change of the programme's numbering", async () => {
      const programmeId = await createProgramme("Renumbered");
      await create({ title: "S1E9", programmeId, season: 1, episode: 9 });
      await create({ title: "S2E2", programmeId, season: 2, episode: 2 });
      expect(await nextEpisode(programmeId, 2)).toBe(3);
      const changed = await call(
        owner.cookie,
        "PATCH",
        `/api/items/programmes/${programmeId}`,
        { episodeNumbering: "across_seasons" },
      );
      expect(changed.statusCode).toBe(200);
      expect(await nextEpisode(programmeId, 2)).toBe(10);
    });

    it("ignores trashed items, which do not hold their number", async () => {
      const programmeId = await createProgramme("Trashed Numbers");
      await create({ title: "S1E1", programmeId, season: 1, episode: 1 });
      const last = await create({
        title: "S1E2",
        programmeId,
        season: 1,
        episode: 2,
      });
      expect(await nextEpisode(programmeId, 1)).toBe(3);
      await call(owner.cookie, "POST", `/api/items/${last.id}/trash`);
      expect(await nextEpisode(programmeId, 1)).toBe(2);
    });

    it("proposes no number once the highest is the largest an episode may have", async () => {
      const programmeId = await createProgramme("Full Season");
      await create({
        title: "The last number",
        programmeId,
        season: 1,
        episode: EPISODE_MAX,
      });
      expect(await nextEpisode(programmeId, 1)).toBeNull();
      expect(await nextEpisode(programmeId, 2)).toBe(1);
    });

    it("refuses an unknown programme, another organization's, and a bad season", async () => {
      const elsewhere = await itemCatalog(
        createModuleContext({
          services: services(),
          registry: app.modules,
          moduleId: "core",
          orgId: orgB,
          user: { id: owner.id, role: "owner" },
          log: quietLog,
        }),
      ).createProgramme({ name: "Only in beta" });
      for (const programmeId of [randomUUID(), elsewhere.id]) {
        for (const path of ["next-episode", "seasons", "items"]) {
          const response = await get(
            `/api/items/programmes/${programmeId}/${path}`,
          );
          expect(response.statusCode).toBe(404);
          expect(response.json()).toEqual({
            code: "error.programme.not_found",
            params: { id: programmeId },
          });
        }
      }
      const programmeId = await createProgramme("Strict Queries");
      for (const query of [
        "season=10000",
        "season=-1",
        "season=two",
        "other=1",
      ]) {
        const response = await get(
          `/api/items/programmes/${programmeId}/next-episode?${query}`,
        );
        expect(response.statusCode).toBe(400);
        expect(response.json().code).toBe("error.request.invalid");
      }
      const cursor = await get(
        `/api/items/programmes/${programmeId}/items?cursor=nonsense`,
      );
      expect(cursor.statusCode).toBe(400);
      // A cursor of the right shape whose time cannot exist is refused
      // before it reaches the database.
      const encode = (value: unknown) =>
        Buffer.from(JSON.stringify(value)).toString("base64url");
      const id = "00000000-0000-4000-8000-000000000000";
      for (const at of [
        "2026-02-31 10:00:00+00",
        "2026-13-01 10:00:00+00",
        "2026-12-01 25:00:00+00",
        "2026-12-01 10:61:00+00",
      ]) {
        const season = await get(
          `/api/items/programmes/${programmeId}/items?cursor=${encode([1, at, id])}`,
        );
        expect(season.statusCode).toBe(400);
        expect(season.json().code).toBe("error.request.invalid");
        const list = await get(`/api/items?cursor=${encode([at, id])}`);
        expect(list.statusCode).toBe(400);
        expect(list.json().code).toBe("error.request.invalid");
      }
    });

    it("lists the seasons with their item counts, without the trash", async () => {
      const programmeId = await createProgramme("Season List");
      expect(
        (await get(`/api/items/programmes/${programmeId}/seasons`)).json(),
      ).toEqual({ seasons: [] });
      const created = await (
        await asOwner()
      ).createMany([
        { title: "S2E1", programmeId, season: 2, episode: 1 },
        { title: "S1E1", programmeId, season: 1, episode: 1 },
        { title: "S1E2", programmeId, season: 1, episode: 2 },
        { title: "Special", programmeId },
        { title: "S10E1", programmeId, season: 10, episode: 1 },
        { title: "S3E1", programmeId, season: 3, episode: 1 },
      ]);
      await call(owner.cookie, "POST", `/api/items/${created[5]?.id}/trash`);
      const response = await get(
        `/api/items/programmes/${programmeId}/seasons`,
      );
      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({
        seasons: [
          { season: 1, items: 2 },
          { season: 2, items: 1 },
          { season: 10, items: 1 },
          { season: null, items: 1 },
        ],
      });
    });

    it("lists one season's items in episode order, unnumbered ones last", async () => {
      const programmeId = await createProgramme("Episode Order");
      const items = await asOwner();
      const [e3, e1, none1, e2] = await items.createMany([
        { title: "S1E3", programmeId, season: 1, episode: 3 },
        { title: "S1E1", programmeId, season: 1, episode: 1 },
        { title: "S1 extra", programmeId, season: 1 },
        { title: "S1E2", programmeId, season: 1, episode: 2 },
      ]);
      const none2 = await create({ title: "S1 bonus", programmeId, season: 1 });
      const loose = await create({ title: "Special", programmeId, episode: 4 });
      await create({ title: "S2E1", programmeId, season: 2, episode: 1 });

      const ids: string[] = [];
      let cursor: string | null = null;
      do {
        const response = await get(
          `/api/items/programmes/${programmeId}/items?season=1&limit=2${
            cursor ? `&cursor=${cursor}` : ""
          }`,
        );
        expect(response.statusCode).toBe(200);
        const page = response.json();
        expect(page.items.length).toBeLessThanOrEqual(2);
        ids.push(...page.items.map((item: Item) => item.id));
        cursor = page.nextCursor;
      } while (cursor);
      expect(ids).toEqual([e1?.id, e2?.id, e3?.id, none1?.id, none2.id]);

      // No season given: the items with no season.
      const none = await get(`/api/items/programmes/${programmeId}/items`);
      expect(none.json()).toMatchObject({
        items: [{ id: loose.id }],
        nextCursor: null,
      });
    });

    it("reaches every item of a programme with more than a thousand, season by season", async () => {
      const programmeId = await createProgramme("A Very Long Run");
      const items = await asOwner();
      // 1,050 items: two full seasons, a short one and some with no season.
      const seasons: [number | null, number][] = [
        [1, 500],
        [2, 480],
        [3, 40],
        [null, 30],
      ];
      for (const [season, size] of seasons) {
        await items.createMany(
          Array.from({ length: size }, (_, index) => ({
            title: `Long run ${season ?? "-"}:${index + 1}`,
            programmeId,
            ...(season === null ? {} : { season }),
            episode: index + 1,
          })),
        );
      }

      const listed = await get(`/api/items/programmes/${programmeId}/seasons`);
      expect(listed.json().seasons).toEqual(
        seasons.map(([season, items]) => ({ season, items })),
      );

      const seen = new Set<string>();
      for (const [season, size] of seasons) {
        const episodes: number[] = [];
        let cursor: string | null = null;
        do {
          const query = new URLSearchParams({ limit: "100" });
          if (season !== null) query.set("season", String(season));
          if (cursor) query.set("cursor", cursor);
          const response = await get(
            `/api/items/programmes/${programmeId}/items?${query}`,
          );
          expect(response.statusCode).toBe(200);
          const page = response.json();
          for (const item of page.items as Item[]) {
            expect(item.season).toBe(season);
            seen.add(item.id);
            episodes.push(item.episode ?? 0);
          }
          cursor = page.nextCursor;
        } while (cursor);
        expect(episodes).toEqual(
          Array.from({ length: size }, (_, index) => index + 1),
        );
        expect(await nextEpisode(programmeId, season ?? undefined)).toBe(
          size + 1,
        );
      }
      expect(seen.size).toBe(1_050);
    });
  });
});
