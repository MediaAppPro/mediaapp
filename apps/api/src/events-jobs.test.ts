// Events through the outbox, and jobs with their whenDisabled policies
// (module contract, sections 6, 7, 8 and 10).
import { randomBytes, randomUUID } from "node:crypto";
import {
  type Cache,
  type EventEnvelope,
  type ModuleContext,
  type ModuleRegistry,
  type ModuleRuntime,
  type RuntimeLogger,
  countParkedJobs,
  createModuleContext,
  createModuleRegistry,
  createModuleRuntime,
  createQueueConnection,
  defineModule,
  discardParkedJobs,
  releaseParkedJobs,
  setModuleEnabled,
  syncMultiTenant,
  withOrgContext,
} from "@mediaapp/core/host";
import { sql } from "drizzle-orm";
import {
  type TestDatabase,
  createTestCache,
  createTestDatabase,
  serviceUrls,
} from "./testing.ts";

interface Run {
  name: string;
  orgId: string;
  data: unknown;
  resumed: boolean;
  progress: unknown;
  hasUser: boolean;
  canRead: boolean;
}

const received: { moduleId: string; event: EventEnvelope }[] = [];
const runs: Run[] = [];
/** The organizations `notes.onEnable` ran for. */
const enabledHooks: string[] = [];

/** Lets a test hold the `notes.transfer` job between two progress steps. */
let transferGate: { started: () => void; proceed: Promise<void> } | undefined;

const record = (name: string) => {
  return async (
    ctx: ModuleContext,
    data: unknown,
    job: { resumed: boolean; progress: unknown },
  ) => {
    runs.push({
      name,
      orgId: ctx.org.id,
      data,
      resumed: job.resumed,
      progress: job.progress,
      hasUser: ctx.user !== undefined,
      canRead: await ctx.can("notes.read"),
    });
  };
};

/** Emits an event and has jobs of all three policies. */
const notes = defineModule({
  id: "notes",
  provides: { "note-taking": () => ({}) },
  permissions: [
    { key: "notes.read", scope: "organization", defaultRoles: ["member"] },
  ],
  onEnable: (ctx) => {
    enabledHooks.push(ctx.org.id);
  },
  events: {
    emits: ["note-taking.note.created"],
    subscribes: {
      "note-taking.note.created": (_ctx, event) => {
        received.push({ moduleId: "notes", event });
      },
    },
  },
  jobs: {
    "notes.remind": {
      whenDisabled: "expire",
      expireAfter: "1h",
      run: record("notes.remind"),
    },
    "notes.publish": { whenDisabled: "hold", run: record("notes.publish") },
    "notes.transfer": {
      whenDisabled: "resume",
      run: async (ctx, data, job) => {
        if (transferGate && !job.resumed) {
          await job.saveProgress({ step: 1 });
          transferGate.started();
          await transferGate.proceed;
          await job.saveProgress({ step: 2 });
        }
        await record("notes.transfer")(ctx, data, job);
      },
    },
  },
});

/** Subscribes to the notes event through the capability. */
const digest = defineModule({
  id: "digest",
  uses: ["note-taking"],
  events: {
    subscribes: {
      "note-taking.note.created": (_ctx, event) => {
        received.push({ moduleId: "digest", event });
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

/** Waits until `check` holds, or fails after a few seconds. */
async function eventually(check: () => boolean | Promise<boolean>) {
  const deadline = Date.now() + 5_000;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error("condition not reached");
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

/** Gives the workers time to pick up anything that should not arrive. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 300));

describe("events and jobs", () => {
  let database: TestDatabase;
  let cache: Cache;
  let connection: ReturnType<typeof createQueueConnection>;
  let registry: ModuleRegistry;
  let runtime: ModuleRuntime;
  let orgA: string;
  let orgB: string;

  const services = () => ({ db: database.client.db, cache });

  const enable = (orgId: string, moduleId: string, enabled = true) =>
    setModuleEnabled(services(), registry, orgId, moduleId, enabled);

  const ctxOf = (moduleId: string, orgId: string, withUser = true) =>
    createModuleContext({
      services: services(),
      registry,
      moduleId,
      orgId,
      log: quietLog,
      ...(withUser ? { user: { id: randomUUID(), role: "member" } } : {}),
    });

  /** Outbox rows of an organization. */
  const outboxCount = async (orgId: string) => {
    const { rows } = await withOrgContext(database.client.db, orgId, (tx) =>
      tx.execute<{ n: number }>(
        sql`select count(*)::int as n from core.outbox`,
      ),
    );
    return rows[0]?.n ?? 0;
  };

  const createOrganization = async (slug: string) => {
    const orgId = randomUUID();
    await withOrgContext(database.client.db, orgId, (tx) =>
      tx.execute(
        sql`insert into core.organization (org_id, slug, name) values (${orgId}, ${slug}, ${slug})`,
      ),
    );
    return orgId;
  };

  beforeAll(async () => {
    database = await createTestDatabase();
    cache = await createTestCache();
    connection = createQueueConnection(serviceUrls().cacheUrl);
    await syncMultiTenant(database.client.db, true);
    registry = createModuleRegistry([notes, digest]);
    runtime = createModuleRuntime({
      services: services(),
      registry,
      connection,
      log: quietLog,
      prefix: `test-${randomBytes(6).toString("hex")}`,
      pollMs: 20,
    });
    runtime.start();
    orgA = await createOrganization("alpha");
    orgB = await createOrganization("beta");
  });

  afterAll(async () => {
    await runtime.close();
    connection.disconnect();
    cache.disconnect();
    await database.drop();
  });

  beforeEach(() => {
    received.length = 0;
    runs.length = 0;
    enabledHooks.length = 0;
    transferGate = undefined;
  });

  describe("emitting", () => {
    it("writes the event in the caller's transaction", async () => {
      const ctx = ctxOf("notes", orgA);
      let seen: string[] = [];
      // Read inside the same transaction, then roll back, so the relay never
      // sees this row.
      await expect(
        ctx.db.tx(async (tx) => {
          await ctx.events.emit("note-taking.note.created", { noteId: 1 });
          const { rows } = await tx.execute<{ name: string }>(
            sql`select name from core.outbox`,
          );
          seen = rows.map((row) => row.name);
          throw new Error("roll back");
        }),
      ).rejects.toThrow("roll back");
      expect(seen).toEqual(["note-taking.note.created"]);
    });

    it("rolls the event back with the transaction", async () => {
      await enable(orgA, "digest");
      const ctx = ctxOf("notes", orgA);
      await expect(
        ctx.db.tx(async () => {
          await ctx.events.emit("note-taking.note.created", { noteId: 2 });
          throw new Error("change failed");
        }),
      ).rejects.toThrow("change failed");
      await runtime.flush();
      await settle();
      expect(received).toEqual([]);
    });

    it("must be called inside ctx.db.tx", async () => {
      await expect(
        ctxOf("notes", orgA).events.emit("note-taking.note.created", {}),
      ).rejects.toThrow("inside ctx.db.tx");
    });

    it("refuses an event the module does not list under emits", async () => {
      const ctx = ctxOf("digest", orgA);
      await expect(
        ctx.db.tx(() => ctx.events.emit("note-taking.note.created", {})),
      ).rejects.toThrow("not under its events.emits");
    });
  });

  describe("delivery", () => {
    it("delivers the envelope to an enabled subscriber", async () => {
      await enable(orgA, "digest");
      const ctx = ctxOf("notes", orgA);
      const id = await ctx.db.tx(() =>
        ctx.events.emit("note-taking.note.created", { noteId: 3 }),
      );
      await eventually(() =>
        received.some((r) => r.moduleId === "digest" && r.event.id === id),
      );
      const delivered = received.find((r) => r.moduleId === "digest");
      expect(delivered?.event).toMatchObject({
        id,
        name: "note-taking.note.created",
        version: 1,
        orgId: orgA,
        actor: { type: "user", id: ctx.user?.id },
        payload: { noteId: 3 },
      });
      expect(Date.parse(delivered?.event.occurredAt ?? "")).not.toBeNaN();
      // The relay deletes the row after it has handed the event on, so the
      // handler can run first: wait for the outbox to empty.
      await eventually(async () => (await outboxCount(orgA)) === 0);
    });

    it("skips a disabled subscriber and does not keep the event", async () => {
      await enable(orgA, "notes");
      await enable(orgA, "digest", false);
      const ctx = ctxOf("notes", orgA);
      const id = await ctx.db.tx(() =>
        ctx.events.emit("note-taking.note.created", { noteId: 4 }),
      );
      // The other subscriber, which is enabled, still gets it.
      await eventually(() =>
        received.some((r) => r.moduleId === "notes" && r.event.id === id),
      );
      await settle();
      expect(received.some((r) => r.moduleId === "digest")).toBe(false);

      await enable(orgA, "digest");
      await settle();
      expect(received.some((r) => r.moduleId === "digest")).toBe(false);
    });

    it("is per organization", async () => {
      await enable(orgA, "digest");
      await enable(orgB, "digest", false);
      await enable(orgB, "notes", false);
      const ctx = ctxOf("notes", orgB);
      await ctx.db.tx(() => ctx.events.emit("note-taking.note.created", {}));
      await runtime.flush();
      await settle();
      expect(received).toEqual([]);
    });

    it("delivers once when two relays race", async () => {
      await enable(orgA, "digest");
      await runtime.flush();
      const ctx = ctxOf("notes", orgA);
      const ids = await ctx.db.tx(async () => [
        await ctx.events.emit("note-taking.note.created", { n: 1 }),
        await ctx.events.emit("note-taking.note.created", { n: 2 }),
      ]);
      await Promise.all([runtime.relayOnce(), runtime.relayOnce()]);
      await eventually(() =>
        ids.every((id) =>
          received.some((r) => r.moduleId === "digest" && r.event.id === id),
        ),
      );
      await settle();
      expect(
        received.filter(
          (r) => r.moduleId === "digest" && ids.includes(r.event.id),
        ),
      ).toHaveLength(2);
    });

    it("keeps outbox rows out of reach without an organization", async () => {
      const ctx = ctxOf("notes", orgA);
      await ctx.db.tx(async () => {
        await ctx.events.emit("note-taking.note.created", {});
        // A second connection, outside any organization, sees nothing.
        const { rows } = await database.client.pool.query(
          "select count(*)::int as n from core.outbox",
        );
        expect(rows[0].n).toBe(0);
      });
    });
  });

  describe("jobs", () => {
    it("runs a queued job without a user", async () => {
      await enable(orgA, "notes");
      const id = await ctxOf("notes", orgA)
        .queue("notes.publish")
        .add({ postId: 7 });
      expect(typeof id).toBe("string");
      await eventually(() => runs.length === 1);
      expect(runs[0]).toEqual({
        name: "notes.publish",
        orgId: orgA,
        data: { postId: 7 },
        resumed: false,
        progress: null,
        hasUser: false,
        canRead: false,
      });
    });

    it("commits a job with the transaction it was queued in", async () => {
      await enable(orgA, "notes");
      const ctx = ctxOf("notes", orgA);
      await expect(
        ctx.db.tx(async () => {
          await ctx.queue("notes.publish").add({ postId: 8 });
          throw new Error("change failed");
        }),
      ).rejects.toThrow("change failed");
      await runtime.flush();
      await settle();
      expect(runs).toEqual([]);
    });

    it("refuses another module's job", () => {
      expect(() => ctxOf("digest", orgA).queue("notes.publish")).toThrow(
        'has no job "notes.publish"',
      );
    });

    it("expire: runs if enabled in time, and is dropped after", async () => {
      await enable(orgA, "notes", false);
      const ctx = ctxOf("notes", orgA, false);
      await ctx.queue("notes.remind").add({ n: 1 });
      await eventually(
        async () =>
          (await countParkedJobs(services(), orgA, "notes")).expire === 1,
      );
      await enable(orgA, "notes");
      await eventually(() => runs.length === 1);
      expect(runs[0]).toMatchObject({ name: "notes.remind", resumed: true });

      await enable(orgA, "notes", false);
      await ctx.queue("notes.remind").add({ n: 2 });
      await eventually(
        async () =>
          (await countParkedJobs(services(), orgA, "notes")).expire === 1,
      );
      // Its hour has passed.
      await withOrgContext(database.client.db, orgA, (tx) =>
        tx.execute(
          sql`update core.parked_job set expires_at = now() - interval '1 second'`,
        ),
      );
      expect((await countParkedJobs(services(), orgA, "notes")).expire).toBe(0);
      await enable(orgA, "notes");
      await runtime.flush();
      await settle();
      expect(runs).toHaveLength(1);
      const { rows } = await withOrgContext(database.client.db, orgA, (tx) =>
        tx.execute(sql`select id from core.parked_job`),
      );
      expect(rows).toEqual([]);
    });

    it("resume: continues on its own after enabling", async () => {
      await enable(orgA, "notes", false);
      await ctxOf("notes", orgA, false)
        .queue("notes.transfer")
        .add({ file: "a.mov" });
      await eventually(
        async () =>
          (await countParkedJobs(services(), orgA, "notes")).resume === 1,
      );
      expect(runs).toEqual([]);
      await enable(orgA, "notes");
      await eventually(() => runs.length === 1);
      expect(runs[0]).toMatchObject({
        name: "notes.transfer",
        data: { file: "a.mov" },
        resumed: true,
      });
    });

    it("resume: a job stopped mid-run keeps its progress", async () => {
      await enable(orgA, "notes");
      let started!: () => void;
      let proceed!: () => void;
      const hasStarted = new Promise<void>((resolve) => (started = resolve));
      transferGate = {
        started,
        proceed: new Promise<void>((resolve) => (proceed = resolve)),
      };
      await ctxOf("notes", orgA, false)
        .queue("notes.transfer")
        .add({ file: "b.mov" });
      await hasStarted;

      await enable(orgA, "notes", false);
      proceed();
      await eventually(
        async () =>
          (await countParkedJobs(services(), orgA, "notes")).resume === 1,
      );
      expect(runs).toEqual([]);

      await enable(orgA, "notes");
      await eventually(() => runs.length === 1);
      expect(runs[0]).toMatchObject({
        resumed: true,
        progress: { step: 2 },
        data: { file: "b.mov" },
      });
    });

    it("hold: waits for a user to release or discard it", async () => {
      await enable(orgA, "notes", false);
      const ctx = ctxOf("notes", orgA, false);
      const first = await ctx.queue("notes.publish").add({ postId: 1 });
      await ctx.queue("notes.publish").add({ postId: 2 });
      await eventually(
        async () =>
          (await countParkedJobs(services(), orgA, "notes")).hold === 2,
      );

      // Releasing needs the module enabled.
      await expect(
        releaseParkedJobs(services(), orgA, "notes"),
      ).rejects.toMatchObject({ code: "error.module.disabled" });

      await enable(orgA, "notes");
      await runtime.flush();
      await settle();
      expect(runs).toEqual([]);
      expect(await countParkedJobs(services(), orgA, "notes")).toEqual({
        expire: 0,
        resume: 0,
        hold: 2,
      });

      expect(await releaseParkedJobs(services(), orgA, "notes", [first])).toBe(
        1,
      );
      await eventually(() => runs.length === 1);
      expect(runs[0]).toMatchObject({ data: { postId: 1 }, resumed: true });

      expect(await discardParkedJobs(services(), orgA, "notes")).toBe(1);
      expect((await countParkedJobs(services(), orgA, "notes")).hold).toBe(0);
    });

    it("parked jobs belong to their organization", async () => {
      await enable(orgB, "notes", false);
      await ctxOf("notes", orgB, false).queue("notes.publish").add({});
      await eventually(
        async () =>
          (await countParkedJobs(services(), orgB, "notes")).hold === 1,
      );
      expect((await countParkedJobs(services(), orgA, "notes")).hold).toBe(0);
      expect(await discardParkedJobs(services(), orgA, "notes")).toBe(0);
      expect(await discardParkedJobs(services(), orgB, "notes")).toBe(1);
    });

    // The worker may only see a job after the module is back on: the
    // transaction that queued it commits after the module was turned off and
    // on again.
    it("hold: is held when the module was off after it was queued", async () => {
      await enable(orgA, "notes");
      const ctx = ctxOf("notes", orgA, false);
      const id = await ctx.db.tx(async () => {
        const id = await ctx.queue("notes.publish").add({ postId: 3 });
        await enable(orgA, "notes", false);
        await enable(orgA, "notes");
        return id;
      });
      await eventually(
        async () =>
          (await countParkedJobs(services(), orgA, "notes")).hold === 1,
      );
      await settle();
      expect(runs).toEqual([]);

      // A user's release runs it.
      expect(await releaseParkedJobs(services(), orgA, "notes", [id])).toBe(1);
      await eventually(() => runs.length === 1);
      expect(runs[0]).toMatchObject({ data: { postId: 3 }, resumed: true });
      await settle();
      expect(await countParkedJobs(services(), orgA, "notes")).toEqual({
        expire: 0,
        resume: 0,
        hold: 0,
      });
    });

    it("expire: is dropped when past its time after the module was off", async () => {
      await enable(orgA, "notes");
      const ctx = ctxOf("notes", orgA, false);
      await ctx.db.tx(async (tx) => {
        await ctx.queue("notes.remind").add({ n: "late" });
        // Queued two hours ago; its hour has passed.
        await tx.execute(
          sql`update core.outbox set body = jsonb_set(body, '{queuedAt}', to_jsonb(${new Date(Date.now() - 2 * 3_600_000).toISOString()}::text)) where name = 'notes.remind'`,
        );
        await ctx.queue("notes.remind").add({ n: "in time" });
        await enable(orgA, "notes", false);
        await enable(orgA, "notes");
      });
      await eventually(() =>
        runs.some((run) => (run.data as { n: string }).n === "in time"),
      );
      await settle();
      expect(runs).toHaveLength(1);
      const { rows } = await withOrgContext(database.client.db, orgA, (tx) =>
        tx.execute(sql`select id from core.parked_job`),
      );
      expect(rows).toEqual([]);
    });
  });

  describe("first activation", () => {
    it("queues one lifecycle job when requests race", async () => {
      const orgId = await createOrganization("gamma");
      const changed = await Promise.all(
        Array.from({ length: 6 }, () => enable(orgId, "notes")),
      );
      expect(changed.filter(Boolean)).toHaveLength(1);
      await runtime.flush();
      await eventually(() => enabledHooks.includes(orgId));
      await settle();
      expect(enabledHooks.filter((id) => id === orgId)).toHaveLength(1);
    });
  });
});
