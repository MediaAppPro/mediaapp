// Turning modules on and off from the organization API, onEnable and
// onDisable, pending work and held jobs (#27; module contract, sections 7–9).
import { randomBytes } from "node:crypto";
import {
  type Cache,
  type ModuleRuntime,
  type RuntimeLogger,
  createModuleContext,
  createModuleRuntime,
  createQueueConnection,
  defineModule,
  openSetup,
  syncMultiTenant,
} from "@mediaapp/core/host";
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

const lifecycle: {
  hook: "enable" | "disable";
  orgId: string;
  user: boolean;
}[] = [];
const published: unknown[] = [];

const notes = defineModule({
  id: "notes",
  jobs: {
    "notes.publish": {
      whenDisabled: "hold",
      run: (_ctx, data) => {
        published.push(data);
      },
    },
  },
  onEnable: (ctx) => {
    lifecycle.push({
      hook: "enable",
      orgId: ctx.org.id,
      user: ctx.user !== undefined,
    });
  },
  onDisable: (ctx) => {
    lifecycle.push({
      hook: "disable",
      orgId: ctx.org.id,
      user: ctx.user !== undefined,
    });
  },
});

/** A module with no hooks. */
const tasks = defineModule({ id: "tasks" });

const quietLog: RuntimeLogger = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
  child: () => quietLog,
};

async function eventually(check: () => boolean | Promise<boolean>) {
  const deadline = Date.now() + 5_000;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error("condition not reached");
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 300));

describe("module administration", () => {
  let database: TestDatabase;
  let cache: Cache;
  let connection: ReturnType<typeof createQueueConnection>;
  let app: FastifyInstance;
  let runtime: ModuleRuntime;
  let owner: string;
  let admin: string;
  let member: string;
  let orgId: string;

  const call = (
    method: "GET" | "PUT" | "POST",
    url: string,
    cookie: string,
    payload?: Record<string, unknown>,
    headers: Record<string, string> = ORIGIN,
  ) =>
    app.inject({
      method,
      url,
      headers: { ...headers, cookie },
      ...(payload ? { payload } : {}),
    });

  const BASE = "/api/organizations/current/modules";
  const toggle = (cookie: string, moduleId: string, enabled: boolean) =>
    call("PUT", `${BASE}/${moduleId}`, cookie, { enabled });
  const list = async () =>
    (await call("GET", BASE, owner)).json().modules as {
      id: string;
      enabled: boolean;
      parked: Record<string, number>;
    }[];

  const join = async (email: string, role: "owner" | "admin" | "member") => {
    const invitation = await call(
      "POST",
      "/api/organizations/current/invitations",
      owner,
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
        name: role,
        password: PASSWORD,
      },
    });
    return cookiesFrom(joined.headers["set-cookie"]);
  };

  beforeAll(async () => {
    database = await createTestDatabase();
    cache = await createTestCache();
    connection = createQueueConnection(serviceUrls().cacheUrl);
    await syncMultiTenant(database.client.db, true);
    app = buildTestApp(database.client, cache, {}, {}, [notes, tasks]);
    // The relay runs only on flush, so a test controls when jobs move.
    runtime = createModuleRuntime({
      services: { db: database.client.db, cache },
      registry: app.modules,
      connection,
      log: quietLog,
      prefix: `test-${randomBytes(6).toString("hex")}`,
      pollMs: 60_000,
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
    owner = cookiesFrom(setup.headers["set-cookie"]);
    orgId = setup.json().orgId;
    admin = await join("admin@example.com", "admin");
    member = await join("member@example.com", "member");
  });

  afterAll(async () => {
    await runtime.close();
    await app.close();
    connection.disconnect();
    cache.disconnect();
    await database.drop();
  });

  beforeEach(async () => {
    await runtime.flush();
    await settle();
    lifecycle.length = 0;
    published.length = 0;
  });

  it("lists every installed module, off and with no pending work", async () => {
    const response = await call("GET", BASE, admin);
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      modules: [
        {
          id: "notes",
          enabled: false,
          parked: { expire: 0, resume: 0, hold: 0 },
        },
        {
          id: "tasks",
          enabled: false,
          parked: { expire: 0, resume: 0, hold: 0 },
        },
      ],
    });
  });

  it("is changed by the primary owner alone; other owners and admins read", async () => {
    const other = await join("owner2@example.com", "owner");
    for (const cookie of [other, admin]) {
      expect((await call("GET", BASE, cookie)).statusCode).toBe(200);
      for (const response of [
        await toggle(cookie, "notes", true),
        await call("POST", `${BASE}/notes/held-jobs`, cookie, {
          action: "discard",
        }),
      ]) {
        expect(response.statusCode).toBe(403);
        expect(response.json().code).toBe("error.permission.denied");
      }
    }
    expect((await list()).every((module) => !module.enabled)).toBe(true);
  });

  it("shows a member nothing", async () => {
    for (const response of [
      await call("GET", BASE, member),
      await toggle(member, "notes", true),
      await call("POST", `${BASE}/notes/held-jobs`, member, {
        action: "release",
      }),
    ]) {
      expect(response.statusCode).toBe(403);
      expect(response.json().code).toBe("error.permission.denied");
    }
    expect((await call("GET", BASE, "")).statusCode).toBe(401);
  });

  it("refuses an untrusted origin and unknown fields", async () => {
    const foreign = await call(
      "PUT",
      `${BASE}/notes`,
      owner,
      { enabled: true },
      { origin: "http://evil.example" },
    );
    expect(foreign.json().code).toBe("error.request.origin_untrusted");
    const unknown = await call("PUT", `${BASE}/notes`, owner, {
      enabled: true,
      force: true,
    });
    expect(unknown.statusCode).toBe(400);
    expect(unknown.json().code).toBe("error.request.invalid");
  });

  it("answers not installed for an unknown module", async () => {
    for (const response of [
      await toggle(owner, "billing", true),
      await call("POST", `${BASE}/billing/held-jobs`, owner, {
        action: "discard",
      }),
    ]) {
      expect(response.statusCode).toBe(404);
      expect(response.json()).toEqual({
        code: "error.module.not_installed",
        params: { moduleId: "billing" },
      });
    }
  });

  it("runs onEnable as a job when a module is turned on, once", async () => {
    const response = await toggle(owner, "notes", true);
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ id: "notes", enabled: true });
    // Turning it on again changes nothing and queues nothing.
    await toggle(owner, "notes", true);
    await runtime.flush();
    await eventually(() => lifecycle.length === 1);
    await settle();
    expect(lifecycle).toEqual([{ hook: "enable", orgId, user: false }]);
  });

  it("runs onDisable as a job when a module is turned off", async () => {
    await toggle(owner, "notes", true);
    await runtime.flush();
    await settle();
    lifecycle.length = 0;

    expect((await toggle(owner, "notes", false)).json().enabled).toBe(false);
    await runtime.flush();
    await eventually(() => lifecycle.length === 1);
    expect(lifecycle).toEqual([{ hook: "disable", orgId, user: false }]);
  });

  it("skips a hook when the state changed again before it ran", async () => {
    await toggle(owner, "notes", false);
    await runtime.flush();
    await settle();
    lifecycle.length = 0;

    await toggle(owner, "notes", true);
    await toggle(owner, "notes", false);
    await runtime.flush();
    await eventually(() => lifecycle.length === 1);
    await settle();
    expect(lifecycle).toEqual([{ hook: "disable", orgId, user: false }]);
  });

  it("works for a module without hooks", async () => {
    expect((await toggle(owner, "tasks", true)).json().enabled).toBe(true);
    expect((await toggle(owner, "tasks", false)).json().enabled).toBe(false);
  });

  it("shows held jobs as pending work, and releases or discards them", async () => {
    await toggle(owner, "notes", false);
    // Jobs queued while the module is off are held.
    const ctx = createModuleContext({
      services: { db: database.client.db, cache },
      registry: app.modules,
      moduleId: "notes",
      orgId,
      log: quietLog,
    });
    const first = await ctx.queue("notes.publish").add({ post: 1 });
    await ctx.queue("notes.publish").add({ post: 2 });
    await runtime.flush();
    await eventually(
      async () =>
        (await list()).find((m) => m.id === "notes")?.parked["hold"] === 2,
    );

    // Releasing needs the module on.
    const refused = await call("POST", `${BASE}/notes/held-jobs`, owner, {
      action: "release",
    });
    expect(refused.statusCode).toBe(403);
    expect(refused.json().code).toBe("error.module.disabled");

    const enabled = await toggle(owner, "notes", true);
    expect(enabled.json().parked).toEqual({ expire: 0, resume: 0, hold: 2 });

    const released = await call("POST", `${BASE}/notes/held-jobs`, owner, {
      action: "release",
      ids: [first],
    });
    expect(released.json()).toEqual({ count: 1 });
    await runtime.flush();
    await eventually(() => published.length === 1);
    expect(published).toEqual([{ post: 1 }]);

    const discarded = await call("POST", `${BASE}/notes/held-jobs`, owner, {
      action: "discard",
    });
    expect(discarded.json()).toEqual({ count: 1 });
    expect((await list()).find((m) => m.id === "notes")?.parked).toEqual({
      expire: 0,
      resume: 0,
      hold: 0,
    });
  });
});
