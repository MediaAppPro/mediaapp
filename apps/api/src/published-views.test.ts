// Published views (#172; module contract, sections 4, 5 and 10): the checks
// at startup, `ctx.reads`, and that the build's own modules pass the checks.
import { randomUUID } from "node:crypto";
import {
  type Cache,
  CoreSchemaError,
  type ModuleManifest,
  ModuleMigrationError,
  type ModuleRegistry,
  type RuntimeLogger,
  createModuleContext,
  createModuleRegistry,
  defineModule,
  migrateCore,
  migrateModules,
  setModuleEnabled,
  syncMultiTenant,
  withOrgContext,
} from "@mediaapp/core/host";
import { sql } from "drizzle-orm";
import { installed } from "./modules.ts";
import {
  type TestDatabase,
  createTestCache,
  createTestDatabase,
  insertBareOrganization,
} from "./testing.ts";

/** Publishes one of its two views. Only tests install it. */
const boards = defineModule({
  id: "boards",
  publishes: ["card_status"],
  migrations: new URL("./fixtures/module-migrations/boards/", import.meta.url),
});

/** The published views that are not in the database after migrations. */
async function missingViews(
  { client }: TestDatabase,
  manifests: readonly ModuleManifest[],
): Promise<string[]> {
  const published = [
    "core.items_view",
    "core.workflow_steps_view",
    ...manifests.flatMap(({ id, publishes = [] }) =>
      publishes.map((view) => `${id.replaceAll("-", "_")}.${view}`),
    ),
  ];
  const { rows } = await client.pool.query<{ name: string }>(
    "select table_schema || '.' || table_name as name from information_schema.views",
  );
  const existing = new Set(rows.map((row) => row.name));
  return published.filter((name) => !existing.has(name));
}

describe("the views this build publishes", () => {
  let database: TestDatabase;

  beforeAll(async () => {
    database = await createTestDatabase();
  });

  afterAll(async () => {
    await database.drop();
  });

  // Fails CI when a migration drops or renames a view that an installed
  // module, or core, still publishes.
  it("all exist after migrations", async () => {
    await migrateModules(database.client, installed);
    expect(await missingViews(database, installed)).toEqual([]);
  });

  it("would be reported when one is missing", async () => {
    await migrateModules(database.client, [boards]);
    expect(await missingViews(database, [boards])).toEqual([]);
    expect(
      await missingViews(database, [{ ...boards, publishes: ["card_gone"] }]),
    ).toEqual(["boards.card_gone"]);
  });
});

describe("the startup check of published views", () => {
  let database: TestDatabase;
  const query = (text: string) => database.client.pool.query(text);
  const start = (manifest: ModuleManifest = boards) =>
    migrateModules(database.client, [manifest]);

  beforeAll(async () => {
    database = await createTestDatabase();
    await start();
  });

  afterAll(async () => {
    await database.drop();
  });

  /** Runs `check` with the database changed, then changes it back. */
  const whileChanged = async (
    change: string,
    back: string,
    check: () => Promise<void>,
  ) => {
    await query(change);
    try {
      await check();
    } finally {
      await query(back);
    }
  };

  const expectRefused = async (problem: string) => {
    const run = start();
    await expect(run).rejects.toThrow(ModuleMigrationError);
    await expect(run).rejects.toThrow(
      `module "boards" breaks the rules of published views (module contract, section 10):\n${problem}`,
    );
  };

  it("refuses a published view that does not exist", async () => {
    await whileChanged(
      "alter view boards.card_status rename to card_state",
      "alter view boards.card_state rename to card_status",
      () =>
        expectRefused(
          'view "boards"."card_status" is published but does not exist',
        ),
    );
    await start();
  });

  it("does not take a table of that name for a view", async () => {
    await expect(start({ ...boards, publishes: ["card"] })).rejects.toThrow(
      'view "boards"."card" is published but does not exist',
    );
  });

  it("refuses a view without security_invoker, or with it off", async () => {
    const problem =
      'view "boards"."card_status" does not have security_invoker = true';
    const back = "alter view boards.card_status set (security_invoker = true)";
    await whileChanged(
      "alter view boards.card_status reset (security_invoker)",
      back,
      () => expectRefused(problem),
    );
    await whileChanged(
      "alter view boards.card_status set (security_invoker = off)",
      back,
      () => expectRefused(problem),
    );
  });

  it("accepts security_invoker however the migration wrote it", async () => {
    await whileChanged(
      "alter view boards.card_status set (security_invoker = on)",
      "alter view boards.card_status set (security_invoker = true)",
      () => start(),
    );
  });

  it("refuses a view that does not expose org_id", async () => {
    await whileChanged(
      "alter view boards.card_status rename column org_id to organization",
      "alter view boards.card_status rename column organization to org_id",
      () => expectRefused('view "boards"."card_status" does not expose org_id'),
    );
  });

  it("leaves a view alone that is not published", async () => {
    await whileChanged(
      "alter view boards.card_draft reset (security_invoker)",
      "alter view boards.card_draft set (security_invoker = true)",
      () => start(),
    );
  });

  it("checks core's own views the same way", async () => {
    const cases = [
      [
        "alter view core.items_view rename to items_gone",
        "alter view core.items_gone rename to items_view",
        'view "core"."items_view" is published but does not exist',
      ],
      [
        "alter view core.items_view reset (security_invoker)",
        "alter view core.items_view set (security_invoker = true)",
        'view "core"."items_view" does not have security_invoker = true',
      ],
      [
        "alter view core.items_view rename column org_id to organization",
        "alter view core.items_view rename column organization to org_id",
        'view "core"."items_view" does not expose org_id',
      ],
      [
        "alter view core.workflow_steps_view rename to steps_gone",
        "alter view core.steps_gone rename to workflow_steps_view",
        'view "core"."workflow_steps_view" is published but does not exist',
      ],
      [
        "alter view core.workflow_steps_view reset (security_invoker)",
        "alter view core.workflow_steps_view set (security_invoker = true)",
        'view "core"."workflow_steps_view" does not have security_invoker = true',
      ],
    ] as const;
    for (const [change, back, problem] of cases) {
      await whileChanged(change, back, async () => {
        const run = migrateCore(database.client);
        await expect(run).rejects.toThrow(CoreSchemaError);
        await expect(run).rejects.toThrow(problem);
      });
    }
    await migrateCore(database.client);
  });
});

describe("ctx.reads", () => {
  let database: TestDatabase;
  let cache: Cache;
  let registry: ModuleRegistry;
  let orgA: string;
  let orgB: string;

  /** Reads boards' views, one of a module not in the build, and no other. */
  const reports = defineModule({
    id: "reports",
    reads: ["boards.card_status", "boards.card_draft", "archive.assets"],
  });
  /** Declares nothing. */
  const loner = defineModule({ id: "loner" });

  const quietLog: RuntimeLogger = {
    debug: () => undefined,
    info: () => undefined,
    warn: () => undefined,
    error: () => undefined,
    child: () => quietLog,
  };
  const services = () => ({ db: database.client.db, cache });
  const ctxOf = (moduleId: string, orgId = orgA) =>
    createModuleContext({
      services: services(),
      registry,
      moduleId,
      orgId,
      log: quietLog,
    });
  const enable = (orgId: string, enabled: boolean) =>
    setModuleEnabled(services(), registry, orgId, "boards", enabled);

  beforeAll(async () => {
    database = await createTestDatabase();
    cache = await createTestCache();
    await syncMultiTenant(database.client.db, true);
    registry = createModuleRegistry([boards, reports, loner]);
    await migrateModules(database.client, registry.modules);
    orgA = randomUUID();
    orgB = randomUUID();
    for (const [orgId, slug] of [
      [orgA, "alpha"],
      [orgB, "beta"],
    ] as const) {
      await withOrgContext(database.client.db, orgId, (tx) =>
        insertBareOrganization(tx, orgId, slug),
      );
      await enable(orgId, true);
    }
  });

  afterAll(async () => {
    cache.disconnect();
    await database.drop();
  });

  it("returns the view's qualified name, ready for a query", async () => {
    for (const [orgId, status] of [
      [orgA, "open"],
      [orgB, "done"],
    ] as const) {
      await ctxOf("boards", orgId).db.tx((tx) =>
        tx.execute(
          sql`insert into boards.card (org_id, item_id, status) values (${orgId}, ${randomUUID()}, ${status})`,
        ),
      );
    }
    const ctx = ctxOf("reports");
    const view = await ctx.reads("boards.card_status");
    expect(view).toBe('"boards"."card_status"');
    const { rows } = await ctx.db.tx((tx) =>
      tx.execute(sql`select status from ${sql.raw(view as string)}`),
    );
    // Only the current organization's rows.
    expect(rows).toEqual([{ status: "open" }]);
  });

  it("is null for a view the module does not declare under reads", async () => {
    expect(await ctxOf("loner").reads("boards.card_status")).toBeNull();
  });

  it("is null for a module that is not in the build", async () => {
    expect(await ctxOf("reports").reads("archive.assets")).toBeNull();
  });

  it("is null for a view the other module does not publish", async () => {
    expect(await ctxOf("reports").reads("boards.card_draft")).toBeNull();
  });

  it("is null while the other module is disabled for the organization", async () => {
    const ctx = ctxOf("reports");
    await enable(orgA, false);
    try {
      expect(await ctx.reads("boards.card_status")).toBeNull();
      expect(
        await ctxOf("reports", orgB).reads("boards.card_status"),
      ).not.toBeNull();
    } finally {
      await enable(orgA, true);
    }
    expect(await ctx.reads("boards.card_status")).not.toBeNull();
  });

  it("refuses to be called inside ctx.db.tx", async () => {
    const ctx = ctxOf("reports");
    await expect(
      ctx.db.tx(() => ctx.reads("boards.card_status")),
    ).rejects.toThrow("ctx.reads must not be called inside ctx.db.tx");
  });
});
