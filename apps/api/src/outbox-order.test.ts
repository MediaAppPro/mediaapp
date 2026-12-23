// The relay hands events to the queue in the order they were written
// (module contract, section 10; #159): within a transaction, and within an
// organization, even with two relays or after a hand-over that failed.
import { randomBytes, randomUUID } from "node:crypto";
import {
  cpSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  type Cache,
  type ModuleRegistry,
  type ModuleRuntime,
  type RuntimeLogger,
  createModuleContext,
  createModuleRegistry,
  createModuleRuntime,
  createQueueConnection,
  defineModule,
  migrateCore,
  setModuleEnabled,
  syncMultiTenant,
  withOrgContext,
} from "@mediaapp/core/host";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import {
  type TestDatabase,
  createTestCache,
  createTestDatabase,
  serviceUrls,
} from "./testing.ts";

const MIGRATIONS = fileURLToPath(
  new URL("../../../packages/core/migrations", import.meta.url),
);
/** The migration that adds the ordering column. */
const ORDER = /^\d{4}_outbox_order$/;

const NOTE = "note-taking.note.created";
const received: { orgId: string; n: number }[] = [];

const notes = defineModule({
  id: "notes",
  provides: { "note-taking": () => ({}) },
  events: {
    emits: [NOTE],
    subscribes: {
      [NOTE]: (_ctx, event) => {
        const { n } = event.payload as { n: number };
        received.push({ orgId: event.orgId, n });
      },
    },
  },
});

const quietLog: RuntimeLogger = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
  child: () => quietLog,
};

const upTo = (count: number) => Array.from({ length: count }, (_, n) => n);

describe("the order of the outbox", () => {
  let database: TestDatabase;
  let cache: Cache;
  let connection: ReturnType<typeof createQueueConnection>;
  let registry: ModuleRegistry;
  let folder: string;
  const orgA = randomUUID();
  const orgB = randomUUID();
  const open: ModuleRuntime[] = [];

  const services = () => ({ db: database.client.db, cache });

  /**
   * Runtimes on one queue of their own. Their workers run one job at a
   * time, so the handler receives what the relay handed over, in order.
   */
  const runtimes = (count: number, batchSize: number) => {
    const prefix = `test-${randomBytes(6).toString("hex")}`;
    const made = upTo(count).map(() =>
      createModuleRuntime({
        services: services(),
        registry,
        connection,
        log: quietLog,
        prefix,
        batchSize,
        concurrency: 1,
        // Relayed by the test alone, after the first look at start.
        pollMs: 3_600_000,
      }),
    );
    open.push(...made);
    return made as [ModuleRuntime, ...ModuleRuntime[]];
  };

  const emit = (orgId: string, numbers: readonly number[]) => {
    const ctx = createModuleContext({
      services: services(),
      registry,
      moduleId: "notes",
      orgId,
      log: quietLog,
    });
    return ctx.db.tx(async () => {
      for (const n of numbers) await ctx.events.emit(NOTE, { n });
    });
  };

  const asRelay = (query: ReturnType<typeof sql>) =>
    database.client.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('app.outbox_relay', 'on', true)`);
      return (await tx.execute<Record<string, unknown>>(query)).rows;
    });

  const receivedBy = (orgId: string) =>
    received.filter((event) => event.orgId === orgId).map(({ n }) => n);

  async function eventually(check: () => boolean) {
    const deadline = Date.now() + 4_000;
    while (!check()) {
      if (Date.now() > deadline) throw new Error("condition not reached");
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }

  beforeAll(async () => {
    database = await createTestDatabase({ migrate: false });
    cache = await createTestCache();
    connection = createQueueConnection(serviceUrls().cacheUrl);
    registry = createModuleRegistry([notes]);
    // Core's migrations up to the one before the ordering column.
    folder = mkdtempSync(join(tmpdir(), "mediaapp-migrations-"));
    cpSync(MIGRATIONS, folder, { recursive: true });
    const journalPath = join(folder, "meta", "_journal.json");
    const journal = JSON.parse(readFileSync(journalPath, "utf8")) as {
      entries: { tag: string }[];
    };
    const first = journal.entries.findIndex(({ tag }) => ORDER.test(tag));
    if (first < 0) throw new Error("No ordering migration.");
    journal.entries = journal.entries.slice(0, first);
    writeFileSync(journalPath, JSON.stringify(journal));
    await migrate(drizzle({ client: database.client.pool }), {
      migrationsFolder: folder,
      migrationsTable: "core_migrations",
      migrationsSchema: "drizzle",
    });
    await syncMultiTenant(database.client.db, true);
    for (const [orgId, slug] of [
      [orgA, "alpha"],
      [orgB, "beta"],
    ] as const) {
      await withOrgContext(database.client.db, orgId, (tx) =>
        tx.execute(
          sql`insert into core.organization (org_id, slug, name) values (${orgId}, ${slug}, ${slug})`,
        ),
      );
    }
  });

  afterEach(async () => {
    await Promise.all(open.splice(0).map((runtime) => runtime.close()));
    received.length = 0;
  });

  afterAll(async () => {
    connection.disconnect();
    cache.disconnect();
    rmSync(folder, { recursive: true, force: true });
    await database.drop();
  });

  it("numbers the rows already waiting by time, and leaves the policies alone", async () => {
    const protection = async () =>
      (
        await database.client.pool.query(
          `select c.relrowsecurity, c.relforcerowsecurity, p.policyname, p.permissive,
                  p.roles::text, p.cmd, p.qual, p.with_check
             from pg_class c
             join pg_policies p on p.schemaname = 'core' and p.tablename = c.relname
            where c.oid = 'core.outbox'::regclass order by p.policyname`,
        )
      ).rows as Record<string, unknown>[];
    await asRelay(sql`delete from core.outbox`);
    // Written in another order than their times.
    for (const [name, at] of [
      ["third", "2026-12-03T10:00:00Z"],
      ["first", "2026-12-01T10:00:00Z"],
      ["second", "2026-12-02T10:00:00Z"],
    ] as const) {
      await asRelay(
        sql`insert into core.outbox (id, org_id, kind, name, body, created_at)
            values (${randomUUID()}, ${orgA}, 'event', ${name}, '{}'::jsonb, ${at})`,
      );
    }
    const before = await protection();
    expect(before).toHaveLength(2);
    expect(before[0]).toMatchObject({
      relrowsecurity: true,
      relforcerowsecurity: true,
    });

    await migrateCore(database.client);

    expect(await protection()).toEqual(before);
    await asRelay(
      sql`insert into core.outbox (id, org_id, kind, name, body)
          values (${randomUUID()}, ${orgA}, 'event', 'fourth', '{}'::jsonb)`,
    );
    expect(
      await asRelay(sql`select name from core.outbox order by seq`),
    ).toEqual(["first", "second", "third", "fourth"].map((name) => ({ name })));
    await asRelay(sql`delete from core.outbox`);
    for (const orgId of [orgA, orgB]) {
      await setModuleEnabled(services(), registry, orgId, "notes", true);
    }
  });

  it("hands over the events of one transaction in the order written", async () => {
    const [runtime] = runtimes(1, 7);
    await emit(orgA, upTo(60));
    // The last ones are written again where a freed row was, as PostgreSQL
    // does in a busy table, so the order on disk is not the order written.
    await asRelay(
      sql`update core.outbox set name = name where (body->'payload'->>'n')::int % 3 = 0`,
    );
    await runtime.flush();
    runtime.start();
    await eventually(() => receivedBy(orgA).length === 60);
    expect(receivedBy(orgA)).toEqual(upTo(60));
  });

  it("keeps the order of an organization with two relays at work", async () => {
    const [one, two] = runtimes(2, 3) as [ModuleRuntime, ModuleRuntime];
    for (let n = 0; n < 40; n += 4) {
      await emit(orgA, [n, n + 1]);
      await emit(orgB, [n, n + 1]);
      await emit(orgA, [n + 2, n + 3]);
    }
    const left = async () =>
      (await asRelay(sql`select 1 from core.outbox limit 1`)).length > 0;
    while (await left()) await Promise.all([one.relayOnce(), two.relayOnce()]);
    one.start();
    await eventually(() => received.length === 60);
    expect(receivedBy(orgA)).toEqual(upTo(40));
    expect(receivedBy(orgB)).toEqual(
      upTo(40).filter((n) => n % 4 === 0 || n % 4 === 1),
    );
  });

  it("holds an organization's later events while a relay holds an earlier one", async () => {
    const [runtime] = runtimes(1, 100);
    await emit(orgA, [0]);
    // Claimed by a relay that stopped before it handed the event over.
    await asRelay(
      sql`update core.outbox set available_at = now() + interval '30 seconds'
           where kind = 'event'`,
    );
    await emit(orgA, [1, 2]);
    await emit(orgB, [0]);
    await runtime.flush();
    runtime.start();
    await eventually(() => receivedBy(orgB).length === 1);
    expect(receivedBy(orgA)).toEqual([]);
    // Its claim runs out.
    await asRelay(sql`update core.outbox set available_at = now()`);
    await runtime.flush();
    await eventually(() => receivedBy(orgA).length === 3);
    expect(receivedBy(orgA)).toEqual([0, 1, 2]);
  });
});
