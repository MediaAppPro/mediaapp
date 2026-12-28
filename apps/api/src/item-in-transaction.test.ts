// Creating an item inside a module's own transaction (#172; module contract,
// sections 6 and 11): the item, its history and its outbox rows commit or
// roll back with the module's rows.
import { randomUUID } from "node:crypto";
import {
  type Cache,
  type ModuleRegistry,
  type RuntimeLogger,
  type Transaction,
  createModuleContext,
  createModuleRegistry,
  createOrganization,
  createWorkspace,
  defineModule,
  itemCatalog,
  migrateModules,
  syncMultiTenant,
  withOrgContext,
} from "@mediaapp/core/host";
import type { Items, Role } from "@mediaapp/shared";
import { sql } from "drizzle-orm";
import {
  type TestDatabase,
  createTestCache,
  createTestDatabase,
} from "./testing.ts";

/** Has cards that point at items. Only tests install it. */
const boards = defineModule({
  id: "boards",
  migrations: new URL("./fixtures/module-migrations/boards/", import.meta.url),
});

const quietLog: RuntimeLogger = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
  child: () => quietLog,
};

describe("items.create in a module's transaction", () => {
  let database: TestDatabase;
  let cache: Cache;
  let registry: ModuleRegistry;
  let orgA: string;
  let orgB: string;
  let owner: string;
  let member: string;
  let mainId: string;
  let studio: { id: string; number: number };

  const db = () => database.client.db;

  const addUser = async (name: string): Promise<string> => {
    const id = randomUUID();
    await db().execute(
      sql`insert into auth.user (id, name, email, email_verified) values (${id}, ${name}, ${`${id}@example.com`}, true)`,
    );
    return id;
  };

  /** Core's own work, acting for the whole organization. */
  const asCore = <T extends Record<string, unknown>>(
    query: ReturnType<typeof sql>,
    orgId = orgA,
  ) =>
    withOrgContext(db(), orgId, async (tx) => {
      await tx.execute(sql`select set_config('app.whole_org', 'on', true)`);
      return (await tx.execute<T>(query)).rows;
    });

  /** The module's `ctx` for a request, and the capability it got from it. */
  const moduleOf = async (
    user: { id: string; role: Role } | undefined = { id: owner, role: "owner" },
    {
      orgId = orgA,
      workspace,
    }: { orgId?: string; workspace?: { id: string; number: number } } = {},
  ) => {
    const ctx = createModuleContext({
      services: { db: db(), cache },
      registry,
      moduleId: "boards",
      orgId,
      ...(user ? { user } : {}),
      ...(workspace ? { workspace } : {}),
      log: quietLog,
    });
    const items = await ctx.capability<Items>("items");
    if (!items) throw new Error("items is always present");
    return { ctx, items };
  };

  const addCard = (tx: Transaction, itemId: string) =>
    tx.execute(
      sql`insert into boards.card (org_id, item_id, status) values (${orgA}, ${itemId}, 'open')`,
    );

  /** What the database holds, in organization A. */
  const counts = async () => {
    const [row] = await asCore<Record<string, number>>(sql`
      select (select count(*)::int from core.items) as items,
             (select count(*)::int from core.item_history) as history,
             (select count(*)::int from core.outbox) as outbox,
             (select count(*)::int from boards.card) as cards`);
    return row as { items: number; history: number; outbox: number };
  };

  /** Waits until a query in this database waits for another's lock. */
  const untilWaiting = async () => {
    const deadline = Date.now() + 3_000;
    for (;;) {
      const { rows } = await database.client.pool.query(
        "select 1 from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'",
      );
      if (rows.length > 0) return;
      if (Date.now() > deadline) throw new Error("nothing waits for a lock");
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  };

  /** The error a call was refused with. */
  const refusal = (call: Promise<unknown>) =>
    call.then(
      () => {
        throw new Error("expected the call to be refused");
      },
      (error: unknown) => error,
    );

  const createProgramme = async () => {
    const { ctx } = await moduleOf();
    return (await itemCatalog(ctx).createProgramme({ name: randomUUID() })).id;
  };

  beforeAll(async () => {
    database = await createTestDatabase();
    cache = await createTestCache();
    await syncMultiTenant(db(), true);
    registry = createModuleRegistry([boards]);
    await migrateModules(database.client, registry.modules);

    owner = await addUser("Owner");
    member = await addUser("Member");
    orgA = await createOrganization(db(), true, owner, {
      name: "Alpha",
      slug: "alpha",
    });
    orgB = await createOrganization(db(), true, owner, {
      name: "Beta",
      slug: "beta",
    });
    await asCore(
      sql`insert into core.membership (org_id, user_id, role) values (${orgA}, ${member}, 'member')`,
    );
    const [main] = await asCore<{ id: string }>(
      sql`select id from core.workspaces where number = 0`,
    );
    mainId = main?.id as string;
    studio = await createWorkspace(db(), orgA, "Studio");
  });

  afterAll(async () => {
    cache.disconnect();
    await database.drop();
  });

  it("commits the item, its history and its outbox rows with the module's row", async () => {
    const { ctx, items } = await moduleOf();
    const before = await counts();
    const item = await ctx.db.tx(async (tx) => {
      const created = await items.create({ title: "Together" }, tx);
      await addCard(tx, created.id);
      return created;
    });
    expect(item).toMatchObject({ title: "Together", createdBy: owner });
    // The event and the job that indexes the item.
    expect(await counts()).toEqual({
      items: before.items + 1,
      history: before.history + 1,
      outbox: before.outbox + 2,
      cards: 1,
    });
    expect((await items.get([item.id])).items).toEqual([item]);
    const [event] = await asCore<{ body: { payload: { id: string } } }>(
      sql`select body from core.outbox
           where name = 'items.item.created' and body->'payload'->>'id' = ${item.id}`,
    );
    expect(event?.body).toMatchObject({
      orgId: orgA,
      actor: { type: "user", id: owner },
      payload: { id: item.id },
    });
  });

  it("leaves no item, history or outbox row when the module's transaction rolls back", async () => {
    const { ctx, items } = await moduleOf();
    const before = await counts();
    let id: string | undefined;
    let inside: number | undefined;
    await expect(
      ctx.db.tx(async (tx) => {
        const created = await items.create({ title: "Undone" }, tx);
        id = created.id;
        await addCard(tx, created.id);
        const { rows } = await tx.execute<{ n: number }>(
          sql`select count(*)::int as n from core.items where id = ${created.id}`,
        );
        inside = rows[0]?.n;
        throw new Error("the module changed its mind");
      }),
    ).rejects.toThrow("the module changed its mind");
    // It was written, and the rollback took it back.
    expect(inside).toBe(1);
    expect(await counts()).toEqual(before);
    expect((await items.get([id as string])).missing).toEqual([id]);
  });

  it("uses the module's connection, and opens none of its own", async () => {
    const { ctx, items } = await moduleOf();
    const connect = vi.spyOn(database.client.pool, "connect");
    try {
      await ctx.db.tx(async (tx) => {
        await items.create({ title: "One connection" }, tx);
      });
      expect(connect).toHaveBeenCalledTimes(1);
    } finally {
      connect.mockRestore();
    }
  });

  it("leaves the transaction acting for the same user as before", async () => {
    const { ctx, items } = await moduleOf({ id: member, role: "member" });
    const settings = (tx: Transaction) =>
      tx.execute(
        sql`select current_setting('app.org_id', true) as org,
                   current_setting('app.user_id', true) as "user",
                   coalesce(current_setting('app.whole_org', true), '') as whole`,
      );
    await ctx.db.tx(async (tx) => {
      const before = (await settings(tx)).rows[0];
      expect(before).toEqual({ org: orgA, user: member, whole: "" });
      // The member is in no workspace, so core looks up workspace 0 for it.
      const item = await items.create({ title: "By a member" }, tx);
      expect(item.homeWorkspaceHidden).toBe(true);
      expect((await settings(tx)).rows[0]).toEqual(before);
    });
  });

  it("never lets another query of the transaction see every workspace", async () => {
    const { ctx, items } = await moduleOf({ id: member, role: "member" });
    const sees = (tx: Transaction) =>
      tx.execute<{ n: number }>(
        sql`select cardinality(core.visible_workspaces()) as n`,
      );
    // Sent alongside `create`, against the advice, so they run between its
    // statements.
    const seen = await ctx.db.tx(async (tx) => {
      const creating = items.create({ title: "Alongside" }, tx);
      const answers: number[] = [];
      let done = false;
      void creating.finally(() => (done = true)).catch(() => undefined);
      while (!done) {
        const { rows } = await sees(tx);
        answers.push(rows[0]?.n as number);
      }
      await creating;
      return answers;
    });
    expect(seen.length).toBeGreaterThan(1);
    // The member is in no workspace.
    expect(seen.every((n) => n === 0)).toBe(true);
  });

  it("gives the item the home workspace it would have outside", async () => {
    const homes: (string | undefined)[] = [];
    for (const options of [{}, { workspace: studio }]) {
      const { ctx, items } = await moduleOf(undefined, options);
      const { id } = await ctx.db.tx((tx) =>
        items.create({ title: "At home" }, tx),
      );
      const [row] = await asCore<{ workspace_id: string }>(
        sql`select workspace_id from core.items where id = ${id}`,
      );
      homes.push(row?.workspace_id);
    }
    expect(homes).toEqual([mainId, studio.id]);
  });

  it("checks the user's permission as outside", async () => {
    const job = createModuleContext({
      services: { db: db(), cache },
      registry,
      moduleId: "boards",
      orgId: orgA,
      log: quietLog,
    });
    const asJob = await job.capability<Items>("items");
    await expect(
      job.db.tx(async (tx) => asJob?.create({ title: "No user" }, tx)),
    ).rejects.toMatchObject({ code: "error.permission.denied" });
  });

  it("refuses an episode number that is taken, also by the same transaction", async () => {
    const { ctx, items } = await moduleOf();
    const programmeId = await createProgramme();
    const input = { title: "Episode", programmeId, season: 1, episode: 1 };
    await expect(
      ctx.db.tx(async (tx) => {
        await items.create(input, tx);
        await items.create(input, tx);
      }),
    ).rejects.toMatchObject({ code: "error.item.episode_taken" });
    // Neither was kept, so the number is free.
    expect((await items.create(input)).episode).toBe(1);
  });

  it("reports a number taken at the same moment without naming the item", async () => {
    const { ctx, items } = await moduleOf();
    const programmeId = await createProgramme();
    // Written past the capability, whose own calls would wait on each other.
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => (release = resolve));
    let written: () => void = () => undefined;
    const ready = new Promise<void>((resolve) => (written = resolve));
    const first = withOrgContext(db(), orgA, async (tx) => {
      await tx.execute(sql`
        insert into core.items (org_id, title, programme_id, season, episode, episode_scope, workspace_id)
        values (${orgA}, 'First', ${programmeId}, 1, 7, 1, ${mainId})`);
      written();
      await held;
    });
    await ready;
    const second = refusal(
      ctx.db.tx((tx) =>
        items.create(
          { title: "Second", programmeId, season: 1, episode: 7 },
          tx,
        ),
      ),
    );
    // The second waits on the index for the first; then the first commits.
    await untilWaiting();
    release();
    await first;
    expect(await second).toMatchObject({
      code: "error.item.episode_taken",
      params: { episode: 7, itemId: null },
    });
  });

  it("holds the link lock from the first item with a programme", async () => {
    const { ctx, items } = await moduleOf();
    const programmeId = await createProgramme();
    const source = await items.create({ title: "Source" });
    const [kind] = await asCore<{ id: string }>(
      sql`select id from core.item_link_kinds limit 1`,
    );
    // A numbering change takes the link lock, then the programme. If the
    // transaction took them the other way round, the two would deadlock.
    const other = itemCatalog((await moduleOf()).ctx);
    let begin: () => void = () => undefined;
    // Set up out here, so the change is not part of the open transaction.
    const change = new Promise<void>((resolve) => (begin = resolve))
      .then(() =>
        other.updateProgramme(programmeId, {
          episodeNumbering: "across_seasons",
        }),
      )
      .catch((error: unknown) => error);
    await ctx.db.tx(async (tx) => {
      await items.create({ title: "Numbered", programmeId, episode: 1 }, tx);
      begin();
      await untilWaiting();
      await items.create(
        {
          title: "Derived",
          madeFromId: source.id,
          madeFromKindId: kind?.id as string,
        },
        tx,
      );
    });
    expect(await change).toMatchObject({ episodeNumbering: "across_seasons" });
  });

  it("refuses to run inside a transaction it was not given", async () => {
    const { ctx, items } = await moduleOf();
    await expect(
      ctx.db.tx(() => items.create({ title: "Not passed" })),
    ).rejects.toThrow("items must not be called inside ctx.db.tx");
    // The rest of the capability is not transaction-safe.
    await expect(
      ctx.db.tx(() => items.createMany([{ title: "Many" }])),
    ).rejects.toThrow("items must not be called inside ctx.db.tx");
  });

  it("refuses a transaction that is finished, or another organization's", async () => {
    const { ctx, items } = await moduleOf();
    const message =
      "items.create joins only the transaction ctx.db.tx has open";
    const finished = await ctx.db.tx((tx) => Promise.resolve({ tx }));
    await expect(
      items.create({ title: "Too late" }, finished.tx),
    ).rejects.toThrow(message);
    // Also from what the work started and did not wait for.
    let release: () => void = () => undefined;
    const ended = new Promise<void>((resolve) => (release = resolve));
    let late: Promise<unknown> = Promise.resolve();
    await ctx.db.tx((tx) => {
      late = refusal(
        ended.then(() => items.create({ title: "Left behind" }, tx)),
      );
      return Promise.resolve();
    });
    release();
    expect(String(await late)).toContain(message);
    const beta = await moduleOf(undefined, { orgId: orgB });
    await expect(
      beta.ctx.db.tx((tx) => items.create({ title: "Elsewhere" }, tx)),
    ).rejects.toThrow(message);
  });
});
