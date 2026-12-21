// The enabled table, the route guard and the module context (module
// contract, sections 5, 6 and 7).
import {
  MINIMUM_POSTGRES_VERSION,
  type Cache,
  type DatabaseClient,
  type ModuleLogger,
  checkPostgresVersion,
  createDatabase,
  createModuleContext,
  createModuleSchemas,
  defineModule,
  isModuleEnabled,
  moduleContext,
  openSetup,
  postgresVersionProblem,
  setModuleEnabled,
  syncMultiTenant,
} from "@mediaapp/core/host";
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
  unreachableCache,
} from "./testing.ts";

const ORIGIN = { origin: TEST_ORIGIN };
const PASSWORD = "correct horse battery";

/** A module with a table of its own, as a module's migration would make it. */
const notes = defineModule({
  id: "notes",
  permissions: [
    {
      key: "notes.read",
      scope: "organization",
      defaultRoles: ["admin", "member"],
    },
    { key: "notes.delete", scope: "organization", defaultRoles: ["admin"] },
  ],
  routes: async (app: FastifyInstance) => {
    app.get("/whoami", async (request) => {
      const ctx = moduleContext(request);
      return { orgId: ctx.org.id, userId: ctx.user.id, role: ctx.user.role };
    });
    app.get<{ Querystring: { permission: string } }>(
      "/can",
      async (request) => ({
        allowed: await moduleContext(request).can(request.query.permission),
      }),
    );
    app.post<{ Body: { text: string } }>("/notes", async (request, reply) => {
      const ctx = moduleContext(request);
      await ctx.db.tx((tx) =>
        tx.execute(
          sql`insert into notes.note (org_id, text) values (${ctx.org.id}, ${request.body.text})`,
        ),
      );
      return reply.status(201).send({});
    });
    app.get("/notes", async (request) => {
      const ctx = moduleContext(request);
      // No WHERE on org_id: Row-Level Security does the scoping.
      const { rows } = await ctx.db.tx((tx) =>
        tx.execute<{ text: string }>(sql`select text from notes.note`),
      );
      return rows.map((row) => row.text);
    });
  },
});

/** A second module, to ask about another module's permission. */
const tasks = defineModule({
  id: "tasks",
  permissions: [
    { key: "tasks.read", scope: "organization", defaultRoles: ["member"] },
  ],
});

describe("modules", () => {
  let database: TestDatabase;
  let cache: Cache;
  let app: FastifyInstance;
  let owner: string;
  let member: string;
  let orgA: string;
  let orgB: string;

  const request = (
    method: "GET" | "POST",
    url: string,
    cookie: string,
    payload?: Record<string, unknown>,
  ) =>
    app.inject({
      method,
      url,
      headers: { ...ORIGIN, cookie },
      ...(payload ? { payload } : {}),
    });

  const enable = (orgId: string, moduleId: string, enabled = true) =>
    setModuleEnabled(
      { db: database.client.db, cache },
      app.modules,
      orgId,
      moduleId,
      enabled,
    );

  beforeAll(async () => {
    database = await createTestDatabase();
    cache = await createTestCache();
    await syncMultiTenant(database.client.db, true);
    app = buildTestApp(database.client, cache, { multiTenant: true }, {}, [
      notes,
      tasks,
    ]);

    // The schema core creates, and a table as the module's migration would.
    await createModuleSchemas(database.client, ["notes", "tasks"]);
    await database.client.pool.query(`
      create table notes.note (
        id serial primary key,
        org_id uuid not null references core.organization (org_id),
        text text not null
      );
      alter table notes.note enable row level security;
      alter table notes.note force row level security;
      create policy note_current on notes.note
        using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
        with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);
    `);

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
    expect(setup.statusCode).toBe(201);
    owner = cookiesFrom(setup.headers["set-cookie"]);
    orgA = setup.json().orgId;
    const second = await request("POST", "/api/organizations", owner, {
      name: "Beta",
      slug: "beta",
    });
    orgB = second.json().orgId;

    const invitation = await request(
      "POST",
      "/api/organizations/current/invitations",
      owner,
      { email: "member@example.com", role: "member" },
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
        name: "Member",
        password: PASSWORD,
      },
    });
    expect(joined.statusCode).toBe(201);
    member = cookiesFrom(joined.headers["set-cookie"]);
  });

  afterAll(async () => {
    await app.close();
    cache.disconnect();
    await database.drop();
  });

  describe("route guard", () => {
    it("refuses a module that is not enabled, with no row at all", async () => {
      const response = await request("GET", "/api/m/notes/whoami", owner);
      expect(response.statusCode).toBe(403);
      expect(response.json()).toEqual({
        code: "error.module.disabled",
        params: { moduleId: "notes" },
      });
    });

    it("serves an enabled module and gives it the request's ctx", async () => {
      await enable(orgA, "notes");
      const response = await request("GET", "/api/m/notes/whoami", member);
      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({ orgId: orgA, role: "member" });
    });

    it("is enabled per organization", async () => {
      expect(
        await isModuleEnabled({ db: database.client.db, cache }, orgB, "notes"),
      ).toBe(false);
      expect(
        (
          await request("POST", "/api/session/organization", owner, {
            orgId: orgB,
          })
        ).statusCode,
      ).toBe(204);
      const response = await request("GET", "/api/m/notes/whoami", owner);
      expect(response.json().code).toBe("error.module.disabled");
      await request("POST", "/api/session/organization", owner, {
        orgId: orgA,
      });
    });

    it("refuses a request without a session", async () => {
      const response = await app.inject({
        method: "GET",
        url: "/api/m/notes/whoami",
      });
      expect(response.statusCode).toBe(401);
      expect(response.json().code).toBe("error.auth.unauthenticated");
    });

    it("refuses a state-changing request from an untrusted origin", async () => {
      const response = await app.inject({
        method: "POST",
        url: "/api/m/notes/notes",
        headers: { origin: "https://evil.example", cookie: owner },
        payload: { text: "x" },
      });
      expect(response.statusCode).toBe(403);
      expect(response.json().code).toBe("error.request.origin_untrusted");
    });

    it("answers 404 under a module id that is not installed", async () => {
      const response = await request("GET", "/api/m/nothing/here", owner);
      expect(response.statusCode).toBe(404);
    });
  });

  describe("enabled state", () => {
    const notesKey = () => `module-enabled:${orgA}:notes`;

    /** The same cache, with every write held back until `release`. */
    const slowCache = () => {
      let reached = (): void => undefined;
      const atWrite = new Promise<void>((resolve) => (reached = resolve));
      let release = (): void => undefined;
      const held = new Promise<void>((resolve) => (release = resolve));
      type Method = (...values: unknown[]) => unknown;
      const slow = new Proxy(cache, {
        get(target, property) {
          const value: unknown = Reflect.get(target, property);
          if (typeof value !== "function") return value;
          const method = (value as Method).bind(target);
          if (property !== "set") return method;
          return async (...values: unknown[]) => {
            reached();
            await held;
            return method(...values);
          };
        },
      });
      return { cache: slow, atWrite, release };
    };

    it("takes effect at once when changed, despite the cache", async () => {
      await enable(orgA, "notes");
      expect(
        (await request("GET", "/api/m/notes/whoami", owner)).statusCode,
      ).toBe(200);

      await enable(orgA, "notes", false);
      // Held empty: every check reads PostgreSQL until the hold ends.
      expect(await cache.get(notesKey())).toBe("");
      expect(
        (await request("GET", "/api/m/notes/whoami", owner)).json().code,
      ).toBe("error.module.disabled");
      expect(await cache.get(notesKey())).toBe("");

      await enable(orgA, "notes");
      expect(
        (await request("GET", "/api/m/notes/whoami", owner)).statusCode,
      ).toBe(200);
    });

    it("caches the state once no change holds it", async () => {
      await enable(orgA, "notes");
      await cache.del(notesKey());
      const services = { db: database.client.db, cache };
      expect(await isModuleEnabled(services, orgA, "notes")).toBe(true);
      expect(await cache.get(notesKey())).toBe("1");
    });

    it("does not let a check under way put the old state back in the cache", async () => {
      // A check reads the state from the database just before the module is
      // disabled, and writes it to the cache just after. Left alone, the
      // module would be served as enabled until the entry expired.
      await enable(orgA, "notes");
      await cache.del(notesKey());
      const services = { db: database.client.db, cache };
      const slow = slowCache();

      const reading = isModuleEnabled(
        { ...services, cache: slow.cache },
        orgA,
        "notes",
      );
      await slow.atWrite;
      await enable(orgA, "notes", false);
      slow.release();
      // The check that was under way keeps what it read.
      expect(await reading).toBe(true);
      // Every check after the change finds the module disabled.
      expect(await isModuleEnabled(services, orgA, "notes")).toBe(false);
      expect(await isModuleEnabled(services, orgA, "notes")).toBe(false);
      expect(
        (await request("GET", "/api/m/notes/whoami", owner)).json().code,
      ).toBe("error.module.disabled");
    });

    it("holds no row locked while a change waits for the cache", async () => {
      // A slow Valkey must not keep the state's row locked: another change
      // of the same module goes through meanwhile.
      const services = { db: database.client.db, cache };
      const slow = slowCache();

      const waiting = setModuleEnabled(
        { ...services, cache: slow.cache },
        app.modules,
        orgA,
        "notes",
        false,
      );
      await slow.atWrite;
      const meanwhile = enable(orgA, "notes").then(() => "done");
      const late = new Promise<string>((resolve) =>
        setTimeout(() => resolve("still waiting"), 3000),
      );
      expect(await Promise.race([meanwhile, late])).toBe("done");
      // Nothing of the waiting change has happened yet.
      expect(await isModuleEnabled(services, orgA, "notes")).toBe(true);

      slow.release();
      await waiting;
      expect(await isModuleEnabled(services, orgA, "notes")).toBe(false);
    });

    it("keeps the module's data while it is disabled", async () => {
      await enable(orgA, "notes");
      await request("POST", "/api/m/notes/notes", owner, { text: "kept" });
      await enable(orgA, "notes", false);
      await enable(orgA, "notes");
      expect(
        (await request("GET", "/api/m/notes/notes", owner)).json(),
      ).toContain("kept");
    });

    it("refuses to change while Valkey is down, and changes nothing", async () => {
      const down = unreachableCache();
      await expect(
        setModuleEnabled(
          { db: database.client.db, cache: down },
          app.modules,
          orgA,
          "notes",
          false,
        ),
      ).rejects.toMatchObject({
        code: "error.service.unavailable",
        report: true,
        cause: expect.any(Error) as unknown,
      });
      expect(
        await isModuleEnabled(
          { db: database.client.db, cache: down },
          orgA,
          "notes",
        ),
      ).toBe(true);
      down.disconnect();
    });

    it("reads from PostgreSQL while Valkey is down", async () => {
      const down = unreachableCache();
      const services = { db: database.client.db, cache: down };
      expect(await isModuleEnabled(services, orgA, "notes")).toBe(true);
      expect(await isModuleEnabled(services, orgA, "tasks")).toBe(false);
      down.disconnect();
    });

    it("refuses a module that is not installed", async () => {
      await expect(enable(orgA, "unknown")).rejects.toMatchObject({
        code: "error.module.not_installed",
      });
    });

    it("keeps each organization's rows apart", async () => {
      await enable(orgB, "tasks");
      const { rows } = await database.client.pool.query(
        "select * from core.organization_module",
      );
      // Outside a transaction with app.org_id set, no row is visible.
      expect(rows).toEqual([]);
    });
  });

  describe("ctx.db.tx", () => {
    it("scopes every query to the request's organization", async () => {
      await enable(orgA, "notes");
      await enable(orgB, "notes");
      await request("POST", "/api/m/notes/notes", owner, { text: "in alpha" });
      await request("POST", "/api/session/organization", owner, {
        orgId: orgB,
      });
      const inBeta = await request("GET", "/api/m/notes/notes", owner);
      expect(inBeta.json()).toEqual([]);
      await request("POST", "/api/session/organization", owner, {
        orgId: orgA,
      });
      expect(
        (await request("GET", "/api/m/notes/notes", owner)).json(),
      ).toContain("in alpha");
    });
  });

  describe("ctx.can", () => {
    const can = async (cookie: string, permission: string) =>
      (
        await request(
          "GET",
          `/api/m/notes/can?permission=${permission}`,
          cookie,
        )
      ).json().allowed;

    beforeAll(async () => {
      await enable(orgA, "notes");
      await enable(orgA, "tasks", false);
    });

    it("grants a role its permission's default roles", async () => {
      expect(await can(member, "notes.read")).toBe(true);
      expect(await can(member, "notes.delete")).toBe(false);
    });

    it("grants an owner every declared permission", async () => {
      expect(await can(owner, "notes.read")).toBe(true);
      expect(await can(owner, "notes.delete")).toBe(true);
    });

    it("refuses a permission no installed module declares", async () => {
      expect(await can(owner, "notes.publish")).toBe(false);
      expect(await can(owner, "billing.read")).toBe(false);
    });

    it("refuses another module's permission while that module is disabled", async () => {
      expect(await can(member, "tasks.read")).toBe(false);
      await enable(orgA, "tasks");
      expect(await can(member, "tasks.read")).toBe(true);
      await enable(orgA, "tasks", false);
    });
  });

  describe("transaction guards", () => {
    it("needs PostgreSQL 17 or later for transaction_timeout", async () => {
      expect(MINIMUM_POSTGRES_VERSION).toBe(17);
      expect(postgresVersionProblem(170000)).toBeUndefined();
      expect(postgresVersionProblem(180001, "18.1")).toBeUndefined();
      expect(postgresVersionProblem(160008, "16.8")).toBe(
        "PostgreSQL 17 or later is required; the database at DATABASE_URL runs PostgreSQL 16.8. Upgrade PostgreSQL and start the API again.",
      );
      // The database the tests use passes the startup check.
      await expect(
        checkPostgresVersion(serviceUrls().databaseUrl),
      ).resolves.toBeUndefined();
    });

    let guarded: DatabaseClient;
    const connectionErrors = vi.fn();

    beforeAll(() => {
      const url = new URL(database.client.pool.options.connectionString ?? "");
      guarded = createDatabase({
        url: url.toString(),
        max: 2,
        transactionTimeoutMs: 300,
        idleInTransactionTimeoutMs: 200,
        onConnectionError: connectionErrors,
      });
    });

    afterAll(() => guarded.close());

    it("ends a transaction that runs too long", async () => {
      await expect(
        guarded.db.transaction((tx) => tx.execute(sql`select pg_sleep(1)`)),
      ).rejects.toThrow();
      // The closed connection is reported instead of stopping the process,
      // and the pool recovers and serves the next transaction.
      expect(connectionErrors).toHaveBeenCalled();
      const { rows } = await guarded.pool.query("select 1 as ok");
      expect(rows[0].ok).toBe(1);
    });

    it("ends a transaction left idle", async () => {
      await expect(
        guarded.db.transaction(async (tx) => {
          await tx.execute(sql`select 1`);
          await new Promise((resolve) => setTimeout(resolve, 600));
          await tx.execute(sql`select 1`);
        }),
      ).rejects.toThrow();
    });

    it("sets the guards on the application's connections", async () => {
      const { rows } = await database.client.pool.query(
        "select current_setting('transaction_timeout') as total, current_setting('idle_in_transaction_session_timeout') as idle",
      );
      expect(rows[0]).toEqual({ total: "10s", idle: "5s" });
    });

    describe("development warning", () => {
      const logger = () => ({
        debug: vi.fn(),
        info: vi.fn(),
        warn: vi.fn(),
        error: vi.fn(),
      });

      const context = (log: ModuleLogger, slowTransactionMs?: number) =>
        createModuleContext({
          services: { db: database.client.db, cache },
          registry: app.modules,
          moduleId: "notes",
          orgId: orgA,
          user: { id: "00000000-0000-4000-8000-000000000000", role: "owner" },
          log,
          ...(slowTransactionMs === undefined ? {} : { slowTransactionMs }),
        });

      it("warns while a transaction stays open past the threshold", async () => {
        const log = logger();
        await context(log, 20).db.tx((tx) =>
          tx.execute(sql`select pg_sleep(0.1)`),
        );
        expect(log.warn).toHaveBeenCalledTimes(1);
        expect(log.warn.mock.calls[0]?.[0]).toMatchObject({
          moduleId: "notes",
          thresholdMs: 20,
        });
      });

      it("stays quiet for a short transaction", async () => {
        const log = logger();
        await context(log, 1_000).db.tx((tx) => tx.execute(sql`select 1`));
        expect(log.warn).not.toHaveBeenCalled();
      });

      it("is off when no threshold is set, as in production", async () => {
        const log = logger();
        await context(log).db.tx((tx) => tx.execute(sql`select pg_sleep(0.1)`));
        expect(log.warn).not.toHaveBeenCalled();
      });
    });
  });

  describe("module schemas", () => {
    it("creates one schema per module, with hyphens as underscores", async () => {
      await createModuleSchemas(database.client, ["work-monitoring"]);
      // Safe to run again on every startup.
      await createModuleSchemas(database.client, ["work-monitoring"]);
      const { rows } = await database.client.pool.query(
        "select schema_name from information_schema.schemata where schema_name = 'work_monitoring'",
      );
      expect(rows).toHaveLength(1);
    });
  });
});
