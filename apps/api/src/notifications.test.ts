// The in-app inbox (#92): ctx.notify through the outbox, the delivery job,
// Row-Level Security by organization and recipient, the inbox API and the
// 90-day retention.
import { randomBytes, randomUUID } from "node:crypto";
import {
  CORE_NOTIFICATIONS,
  type Cache,
  type ModuleManifest,
  type ModuleRuntime,
  type QueuedJob,
  type RuntimeLogger,
  ModuleStartupError,
  NOTIFICATION_DELIVERY_JOB,
  createModuleContext,
  createModuleRegistry,
  createModuleRuntime,
  createQueueConnection,
  defineModule,
  deleteExpiredNotifications,
  deliverNotification,
  openSetup,
  setModuleEnabled,
  syncMultiTenant,
  withOrgContext,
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
  testKind,
} from "./testing.ts";

const ORIGIN = { origin: TEST_ORIGIN };
const PASSWORD = "correct horse battery";

/** Sends notifications; one type on by default, one off. */
const projects = defineModule({
  id: "projects",
  notifications: {
    task_assigned: { default: "on", scope: "organization", kind: testKind },
    task_changed: { default: "off", scope: "organization", kind: testKind },
  },
});

/** Declares no notification types. */
const quiet = defineModule({ id: "quiet" });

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

type Row = {
  id: string;
  user_id: string;
  type: string;
  source_id: string;
  group_key: string | null;
};

describe("notifications", () => {
  let database: TestDatabase;
  let cache: Cache;
  let app: FastifyInstance;
  let orgId: string;
  /** The owner, and two members. */
  let ana: { id: string; cookie: string };
  let ben: { id: string; cookie: string };
  let cyd: { id: string; cookie: string };
  /** An account that is not a member of the organization. */
  let outsider: string;

  const services = () => ({ db: database.client.db, cache });

  const call = (
    method: "GET" | "PUT" | "POST" | "DELETE",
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

  const userId = async (email: string) => {
    const { rows } = await database.client.db.execute<{ id: string }>(
      sql`select id from auth.user where email = ${email}`,
    );
    const found = rows[0]?.id;
    if (!found) throw new Error(`no user ${email}`);
    return found;
  };

  const join = async (owner: string, email: string) => {
    const invitation = await call(
      "POST",
      "/api/organizations/current/invitations",
      owner,
      { email, role: "member" },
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
    return {
      id: await userId(email),
      cookie: cookiesFrom(joined.headers["set-cookie"]),
    };
  };

  /** Sends a notification as `projects`, in a transaction, as `actor`. */
  const notify = (
    type: string,
    input: Parameters<ReturnType<typeof createModuleContext>["notify"]>[1],
    actor?: string,
    moduleId = "projects",
  ) => {
    const ctx = createModuleContext({
      services: services(),
      registry: app.modules,
      moduleId,
      orgId,
      log: quietLog,
      ...(actor ? { user: { id: actor, role: "member" } } : {}),
    });
    return ctx.db.tx(() => ctx.notify(type, input));
  };

  /** Takes the delivery jobs out of the outbox, as the relay would. */
  const takeDeliveries = () =>
    withOrgContext(database.client.db, orgId, async (tx) => {
      const { rows } = await tx.execute<{ body: QueuedJob }>(
        sql`delete from core.outbox where name = ${NOTIFICATION_DELIVERY_JOB} returning body`,
      );
      return rows.map((row) => row.body);
    });

  /** Runs every pending delivery job once. */
  const deliverPending = async () => {
    for (const job of await takeDeliveries()) {
      await deliverNotification(services(), app.modules, job);
    }
  };

  /**
   * Runs `work` as `user` in the organization, as a hand-written query in
   * core's code would: both settings set, nothing else.
   */
  const asUser = <T>(
    user: string,
    work: (tx: Parameters<Parameters<typeof withOrgContext>[2]>[0]) => T,
  ) =>
    withOrgContext(database.client.db, orgId, async (tx) => {
      await tx.execute(sql`select set_config('app.user_id', ${user}, true)`);
      return work(tx);
    });

  /** Every notification of `user`, read as that user. */
  const inboxOf = async (user: string) => {
    const result = await asUser(user, (tx) =>
      tx.execute<Row>(
        sql`select id, user_id, type, source_id, group_key from core.notifications order by created_at, id`,
      ),
    );
    return result.rows;
  };

  const clearInboxes = async () => {
    for (const user of [ana.id, ben.id, cyd.id]) {
      await asUser(user, (tx) =>
        tx.execute(sql`delete from core.notifications`),
      );
    }
  };

  const enable = (moduleId: string, enabled: boolean) =>
    setModuleEnabled(services(), app.modules, orgId, moduleId, enabled);

  const list = async (cookie: string, query = "") => {
    const response = await call("GET", `/api/notifications${query}`, cookie);
    expect(response.statusCode).toBe(200);
    return response.json() as {
      notifications: {
        id: string;
        readAt: string | null;
        type: string;
        actorId: string | null;
      }[];
      nextCursor: string | null;
    };
  };
  const unread = async (cookie: string) =>
    (await call("GET", "/api/notifications/unread-count", cookie)).json()
      .count as number;

  beforeAll(async () => {
    database = await createTestDatabase();
    cache = await createTestCache();
    await syncMultiTenant(database.client.db, true);
    app = buildTestApp(database.client, cache, {}, {}, [projects, quiet]);

    const setup = await app.inject({
      method: "POST",
      url: "/api/setup",
      headers: ORIGIN,
      payload: {
        token: await openSetup(database.client.db),
        email: "ana@example.com",
        name: "Ana",
        password: PASSWORD,
        organization: { name: "Alpha", slug: "alpha" },
      },
    });
    orgId = setup.json().orgId;
    ana = {
      id: await userId("ana@example.com"),
      cookie: cookiesFrom(setup.headers["set-cookie"]),
    };
    ben = await join(ana.cookie, "ben@example.com");
    cyd = await join(ana.cookie, "cyd@example.com");
    outsider = randomUUID();
    await database.client.db.execute(
      sql`insert into auth.user (id, name, email, email_verified) values (${outsider}, 'Out', 'out@example.com', true)`,
    );
    await enable("projects", true);
    await enable("quiet", true);
  });

  afterAll(async () => {
    await app.close();
    cache.disconnect();
    await database.drop();
  });

  beforeEach(async () => {
    await takeDeliveries();
    await clearInboxes();
  });

  describe("delivery", () => {
    it("writes one notification per recipient per source, however often it is delivered", async () => {
      const sourceId = await notify("task_assigned", {
        to: [ben.id, cyd.id, ben.id],
        params: { title: "Episode 4" },
        target: { route: "task", params: { taskId: "t-1" } },
        groupKey: "task-1",
      });
      const [job] = await takeDeliveries();
      if (!job) throw new Error("no delivery job in the outbox");
      expect(job.name).toBe(NOTIFICATION_DELIVERY_JOB);

      await deliverNotification(services(), app.modules, job);
      await deliverNotification(services(), app.modules, job);

      for (const user of [ben.id, cyd.id]) {
        const rows = await inboxOf(user);
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({
          user_id: user,
          type: "projects.task_assigned",
          source_id: sourceId,
          group_key: "task-1",
        });
      }
    });

    it("does not notify the actor", async () => {
      await notify("task_assigned", { to: [ana.id, ben.id] }, ana.id);
      await deliverPending();
      expect(await inboxOf(ana.id)).toEqual([]);
      expect(await inboxOf(ben.id)).toHaveLength(1);
    });

    it("does not notify the user behind an event, or the actorId given", async () => {
      const handler = createModuleContext({
        services: services(),
        registry: app.modules,
        moduleId: "projects",
        orgId,
        log: quietLog,
        actorId: ana.id,
      });
      await handler.db.tx(() =>
        handler.notify("task_assigned", { to: [ana.id, ben.id] }),
      );
      await notify("task_assigned", { to: [cyd.id, ben.id], actorId: cyd.id });
      await deliverPending();
      expect(await inboxOf(ana.id)).toEqual([]);
      expect(await inboxOf(cyd.id)).toEqual([]);
      expect(await inboxOf(ben.id)).toHaveLength(2);
    });

    it("still delivers when the actor's account was deleted meanwhile", async () => {
      const gone = randomUUID();
      await database.client.db.execute(
        sql`insert into auth.user (id, name, email, email_verified) values (${gone}, 'Gone', 'gone@example.com', true)`,
      );
      await notify("task_assigned", { to: [ben.id] }, gone);
      await database.client.db.execute(
        sql`delete from auth.user where id = ${gone}`,
      );
      await deliverPending();
      const [row] = (await list(ben.cookie)).notifications;
      expect(row?.actorId).toBeNull();
    });

    it("does not notify someone who is not a member", async () => {
      await notify("task_assigned", { to: [outsider, ben.id] });
      await deliverPending();
      expect(await inboxOf(ben.id)).toHaveLength(1);
      const { rows } = await asUser(outsider, (tx) =>
        tx.execute(sql`select 1 from core.notifications`),
      );
      expect(rows).toEqual([]);
    });

    it("does not deliver a type the recipient turned off", async () => {
      const off = await call(
        "PUT",
        "/api/notifications/types/projects.task_assigned/channels/inbox",
        ben.cookie,
        { enabled: false },
      );
      expect(off.statusCode).toBe(200);
      expect(off.json()).toEqual({ enabled: false, fixed: false });
      await notify("task_assigned", { to: [ben.id, cyd.id] });
      await deliverPending();
      expect(await inboxOf(ben.id)).toEqual([]);
      expect(await inboxOf(cyd.id)).toHaveLength(1);
      await call(
        "PUT",
        "/api/notifications/types/projects.task_assigned/channels/inbox",
        ben.cookie,
        { enabled: true },
      );
    });

    it("delivers a type that is off by default only to those who turned it on", async () => {
      await call(
        "PUT",
        "/api/notifications/types/projects.task_changed/channels/inbox",
        ben.cookie,
        { enabled: true },
      );
      await notify("task_changed", { to: [ben.id, cyd.id] });
      await deliverPending();
      expect(await inboxOf(ben.id)).toHaveLength(1);
      expect(await inboxOf(cyd.id)).toEqual([]);
    });

    it("does not deliver a muted group key", async () => {
      const muted = await call("POST", "/api/notifications/mutes", ben.cookie, {
        groupKey: "task-9",
      });
      expect(muted.statusCode).toBe(200);
      await notify("task_assigned", {
        to: [ben.id, cyd.id],
        groupKey: "task-9",
      });
      await notify("task_assigned", { to: [ben.id], groupKey: "task-8" });
      await deliverPending();
      expect((await inboxOf(ben.id)).map((row) => row.group_key)).toEqual([
        "task-8",
      ]);
      expect(await inboxOf(cyd.id)).toHaveLength(1);

      const removed = await call(
        "DELETE",
        "/api/notifications/mutes?groupKey=task-9",
        ben.cookie,
      );
      expect(removed.statusCode).toBe(204);
      await notify("task_assigned", { to: [ben.id], groupKey: "task-9" });
      await deliverPending();
      expect(await inboxOf(ben.id)).toHaveLength(2);
    });

    it("delivers nothing for a disabled module", async () => {
      await enable("projects", false);
      try {
        await notify("task_assigned", { to: [ben.id] });
        await deliverPending();
        expect(await inboxOf(ben.id)).toEqual([]);
      } finally {
        await enable("projects", true);
      }
    });

    it("refuses a type the module did not declare", async () => {
      await expect(notify("task_deleted", { to: [ben.id] })).rejects.toThrow(
        "task_deleted",
      );
      await expect(
        notify("task_assigned", { to: [ben.id] }, undefined, "quiet"),
      ).rejects.toThrow("task_assigned");
      expect(await takeDeliveries()).toEqual([]);
    });

    it("refuses a send outside a transaction, and bad input", async () => {
      const ctx = createModuleContext({
        services: services(),
        registry: app.modules,
        moduleId: "projects",
        orgId,
        log: quietLog,
      });
      await expect(
        ctx.notify("task_assigned", { to: [ben.id] }),
      ).rejects.toThrow("ctx.db.tx");
      await expect(
        notify("task_assigned", { to: ["not-an-id"] }),
      ).rejects.toThrow();
      await expect(
        notify("task_assigned", {
          to: [ben.id],
          params: { text: "x".repeat(5_000) },
        }),
      ).rejects.toThrow();
      await expect(
        notify("task_assigned", {
          to: [ben.id],
          target: { route: "https://evil.test/", params: {} },
        }),
      ).rejects.toThrow();
    });

    it("sends nothing when the transaction rolls back", async () => {
      const ctx = createModuleContext({
        services: services(),
        registry: app.modules,
        moduleId: "projects",
        orgId,
        log: quietLog,
      });
      await expect(
        ctx.db.tx(async () => {
          await ctx.notify("task_assigned", { to: [ben.id] });
          throw new Error("rolled back");
        }),
      ).rejects.toThrow("rolled back");
      expect(await takeDeliveries()).toEqual([]);
    });

    it("is delivered by the module runtime", async () => {
      const connection = createQueueConnection(serviceUrls().cacheUrl);
      let runtime: ModuleRuntime | undefined;
      try {
        runtime = createModuleRuntime({
          services: services(),
          registry: app.modules,
          connection,
          log: quietLog,
          prefix: `test-${randomBytes(6).toString("hex")}`,
          pollMs: 20,
        });
        runtime.start();
        await notify("task_assigned", { to: [ben.id] }, ana.id);
        await eventually(async () => (await inboxOf(ben.id)).length === 1);
      } finally {
        await runtime?.close();
        connection.disconnect();
      }
    });
  });

  describe("Row-Level Security by recipient", () => {
    beforeEach(async () => {
      await notify("task_assigned", { to: [ben.id], groupKey: "task-1" });
      await deliverPending();
    });

    it("hides another member's notifications from a hand-written query", async () => {
      expect(await inboxOf(ben.id)).toHaveLength(1);
      await asUser(ana.id, async (tx) => {
        const read = await tx.execute(
          sql`select * from core.notifications where user_id = ${ben.id}`,
        );
        expect(read.rows).toEqual([]);
        const updated = await tx.execute(
          sql`update core.notifications set read_at = now() where user_id = ${ben.id}`,
        );
        expect(updated.rowCount).toBe(0);
        const deleted = await tx.execute(
          sql`delete from core.notifications where user_id = ${ben.id}`,
        );
        expect(deleted.rowCount).toBe(0);
      });
      expect(await inboxOf(ben.id)).toHaveLength(1);
    });

    it("hides every notification without a user, or in another organization", async () => {
      const { rows } = await withOrgContext(database.client.db, orgId, (tx) =>
        tx.execute(sql`select 1 from core.notifications`),
      );
      expect(rows).toEqual([]);
      const elsewhere = await withOrgContext(
        database.client.db,
        randomUUID(),
        async (tx) => {
          await tx.execute(
            sql`select set_config('app.user_id', ${ben.id}, true)`,
          );
          return tx.execute(sql`select 1 from core.notifications`);
        },
      );
      expect(elsewhere.rows).toEqual([]);
    });

    it("refuses an insert outside the delivery job, even of one's own row", async () => {
      for (const recipient of [ana.id, ben.id]) {
        await expect(
          asUser(ana.id, (tx) =>
            tx.execute(
              sql`insert into core.notifications (org_id, user_id, type, module_id, source_id) values (${orgId}, ${recipient}, 'projects.task_assigned', 'projects', ${randomUUID()})`,
            ),
          ),
        ).rejects.toThrow();
      }
    });

    it("keeps preferences to their owner", async () => {
      await call(
        "PUT",
        "/api/notifications/types/projects.task_changed/channels/inbox",
        ben.cookie,
        { enabled: true },
      );
      await asUser(ana.id, async (tx) => {
        const read = await tx.execute(
          sql`select * from core.notification_preferences where user_id = ${ben.id}`,
        );
        expect(read.rows).toEqual([]);
        const updated = await tx.execute(
          sql`update core.notification_preferences set enabled = false where user_id = ${ben.id}`,
        );
        expect(updated.rowCount).toBe(0);
        const deleted = await tx.execute(
          sql`delete from core.notification_preferences where user_id = ${ben.id}`,
        );
        expect(deleted.rowCount).toBe(0);
      });
      await expect(
        asUser(ana.id, (tx) =>
          tx.execute(
            sql`insert into core.notification_preferences (org_id, user_id, type, channel, enabled) values (${orgId}, ${ben.id}, 'projects.task_assigned', 'inbox', false)`,
          ),
        ),
      ).rejects.toThrow();
      const own = await asUser(ben.id, (tx) =>
        tx.execute(sql`select type from core.notification_preferences`),
      );
      expect(own.rows).toContainEqual({ type: "projects.task_changed" });
    });

    it("keeps mutes to their owner", async () => {
      await call("POST", "/api/notifications/mutes", ben.cookie, {
        groupKey: "task-5",
      });
      await asUser(ana.id, async (tx) => {
        const read = await tx.execute(
          sql`select * from core.notification_mutes where user_id = ${ben.id}`,
        );
        expect(read.rows).toEqual([]);
        const updated = await tx.execute(
          sql`update core.notification_mutes set group_key = 'x' where user_id = ${ben.id}`,
        );
        expect(updated.rowCount).toBe(0);
        const deleted = await tx.execute(
          sql`delete from core.notification_mutes where user_id = ${ben.id}`,
        );
        expect(deleted.rowCount).toBe(0);
      });
      await expect(
        asUser(ana.id, (tx) =>
          tx.execute(
            sql`insert into core.notification_mutes (org_id, user_id, group_key) values (${orgId}, ${ben.id}, 'task-6')`,
          ),
        ),
      ).rejects.toThrow();
      const mutes = await call("GET", "/api/notifications/mutes", ben.cookie);
      expect(
        mutes.json().mutes.map((m: { groupKey: string }) => m.groupKey),
      ).toEqual(["task-5"]);
      await call(
        "DELETE",
        "/api/notifications/mutes?groupKey=task-5",
        ben.cookie,
      );
    });
  });

  describe("the inbox API", () => {
    it("lists the inbox newest first, a page at a time", async () => {
      for (let i = 0; i < 5; i++) {
        await notify("task_assigned", {
          to: [ben.id],
          params: { n: i },
          target: { route: "task", params: { taskId: `t-${i}` } },
        });
      }
      await deliverPending();

      const first = await list(ben.cookie, "?limit=2");
      expect(first.notifications).toHaveLength(2);
      expect(first.notifications[0]).toMatchObject({
        type: "projects.task_assigned",
        moduleId: "projects",
        actorId: null,
        params: { n: 4 },
        target: { route: "task", params: { taskId: "t-4" } },
        groupKey: null,
        readAt: null,
      });
      expect(first.nextCursor).not.toBeNull();
      const second = await list(
        ben.cookie,
        `?limit=2&cursor=${encodeURIComponent(first.nextCursor ?? "")}`,
      );
      const third = await list(
        ben.cookie,
        `?limit=2&cursor=${encodeURIComponent(second.nextCursor ?? "")}`,
      );
      expect(third.nextCursor).toBeNull();
      const seen = [
        ...first.notifications,
        ...second.notifications,
        ...third.notifications,
      ];
      expect(new Set(seen.map((n) => n.id)).size).toBe(5);
      expect(await list(cyd.cookie)).toEqual({
        notifications: [],
        nextCursor: null,
      });
    });

    it("marks read and unread, counts and filters unread", async () => {
      await notify("task_assigned", { to: [ben.id] });
      await notify("task_assigned", { to: [ben.id] });
      await deliverPending();
      expect(await unread(ben.cookie)).toBe(2);

      const [one] = (await list(ben.cookie)).notifications;
      const read = await call("POST", "/api/notifications/read", ben.cookie, {
        ids: [one?.id],
        read: true,
      });
      expect(read.json()).toEqual({ count: 1 });
      expect(await unread(ben.cookie)).toBe(1);
      expect(
        (await list(ben.cookie, "?filter=unread")).notifications,
      ).toHaveLength(1);

      // Someone else's id changes nothing.
      const other = await call("POST", "/api/notifications/read", cyd.cookie, {
        ids: [one?.id],
        read: false,
      });
      expect(other.json()).toEqual({ count: 0 });

      await call("POST", "/api/notifications/read", ben.cookie, {
        ids: [one?.id],
        read: false,
      });
      expect(await unread(ben.cookie)).toBe(2);

      const all = await call("POST", "/api/notifications/read-all", ben.cookie);
      expect(all.json()).toEqual({ count: 2 });
      expect(await unread(ben.cookie)).toBe(0);
    });

    it("hides a disabled module's notifications and types until it is enabled again", async () => {
      await notify("task_assigned", { to: [ben.id] });
      await deliverPending();
      await call(
        "PUT",
        "/api/notifications/types/projects.task_changed/channels/inbox",
        ben.cookie,
        { enabled: true },
      );
      const types = async () =>
        (await call("GET", "/api/notifications/types", ben.cookie)).json()
          .types;

      const on = { enabled: true, fixed: false };
      const optional = { enabled: false, fixed: false };
      // Core's own types come first, and are always listed.
      const core = Object.keys(CORE_NOTIFICATIONS).map((type) => ({
        type: `core.${type}`,
        moduleId: "core",
        settings: { inbox: on, email: optional },
      }));
      expect(await types()).toEqual([
        ...core,
        {
          type: "projects.task_assigned",
          moduleId: "projects",
          settings: { inbox: on, email: optional },
        },
        {
          type: "projects.task_changed",
          moduleId: "projects",
          // Off by default, and turned on above.
          settings: { inbox: on, email: optional },
        },
      ]);

      await enable("projects", false);
      try {
        expect((await list(ben.cookie)).notifications).toEqual([]);
        expect(await unread(ben.cookie)).toBe(0);
        expect(await types()).toEqual(core);
        const all = await call(
          "POST",
          "/api/notifications/read-all",
          ben.cookie,
        );
        expect(all.json()).toEqual({ count: 0 });
      } finally {
        await enable("projects", true);
      }

      expect((await list(ben.cookie)).notifications).toHaveLength(1);
      expect(await unread(ben.cookie)).toBe(1);
      expect((await types())[core.length + 1].settings.inbox).toEqual(on);
    });

    it("refuses an unknown type and a type of a disabled module", async () => {
      const unknown = await call(
        "PUT",
        "/api/notifications/types/projects.task_deleted/channels/inbox",
        ben.cookie,
        { enabled: false },
      );
      expect(unknown.statusCode).toBe(404);
      expect(unknown.json()).toEqual({
        code: "error.notification.type_unknown",
        params: { type: "projects.task_deleted" },
      });
      await enable("projects", false);
      try {
        const disabled = await call(
          "PUT",
          "/api/notifications/types/projects.task_assigned/channels/inbox",
          ben.cookie,
          { enabled: false },
        );
        expect(disabled.statusCode).toBe(404);
      } finally {
        await enable("projects", true);
      }
    });

    it("refuses requests without a session and from an untrusted origin", async () => {
      const anonymous = await app.inject({
        method: "GET",
        url: "/api/notifications/unread-count",
      });
      expect(anonymous.statusCode).toBe(401);
      const foreign = await app.inject({
        method: "POST",
        url: "/api/notifications/read-all",
        headers: { origin: "https://evil.test", cookie: ben.cookie },
      });
      expect(foreign.statusCode).toBe(403);
    });

    it("refuses unknown fields and a malformed cursor", async () => {
      const extra = await call("POST", "/api/notifications/mutes", ben.cookie, {
        groupKey: "a",
        userId: ana.id,
      });
      expect(extra.statusCode).toBe(400);
      const cursor = await call(
        "GET",
        "/api/notifications?cursor=nope",
        ben.cookie,
      );
      expect(cursor.statusCode).toBe(400);
    });

    it("refuses a cursor whose id or time does not parse, before it reaches the database", async () => {
      await notify("task_assigned", { to: [ben.id] });
      await deliverPending();
      const id = "0193b5f0-7c1e-7d3a-9f00-123456789abc";
      for (const cursor of [
        `2026-12-13T12:00:00.000000Z_${"-".repeat(36)}`,
        `2026-02-31T12:00:00.000000Z_${id}`,
        `2026-12-13T25:00:00.000000Z_${id}`,
      ]) {
        const response = await call(
          "GET",
          `/api/notifications?cursor=${encodeURIComponent(cursor)}`,
          ben.cookie,
        );
        expect(response.statusCode).toBe(400);
        expect(response.json().code).toBe("error.request.invalid");
      }
    });
  });

  describe("retention", () => {
    /** Writes a notification as the delivery job would, `days` old. */
    const insertAged = (user: string, days: number) =>
      withOrgContext(database.client.db, orgId, async (tx) => {
        await tx.execute(
          sql`select set_config('app.notification_delivery', 'on', true)`,
        );
        await tx.execute(
          sql`insert into core.notifications (org_id, user_id, type, module_id, source_id, created_at) values (${orgId}, ${user}, 'projects.task_assigned', 'projects', ${randomUUID()}, now() - make_interval(days => ${days}))`,
        );
      });

    it("deletes notifications older than 90 days, read or not, and keeps newer ones", async () => {
      await insertAged(ben.id, 91);
      await insertAged(ben.id, 120);
      await insertAged(cyd.id, 95);
      await insertAged(ben.id, 89);
      await insertAged(cyd.id, 0);
      await asUser(ben.id, (tx) =>
        tx.execute(sql`update core.notifications set read_at = now()`),
      );

      const deleted = await deleteExpiredNotifications(database.client.db, {
        batchSize: 2,
      });
      expect(deleted).toBe(3);
      expect(await inboxOf(ben.id)).toHaveLength(1);
      expect(await inboxOf(cyd.id)).toHaveLength(1);
      expect(
        await deleteExpiredNotifications(database.client.db, { batchSize: 2 }),
      ).toBe(0);
    });
  });

  describe("manifest", () => {
    it("refuses to start with an invalid notification type", () => {
      const broken = {
        id: "broken",
        notifications: { "Task-Assigned": { default: "on" } },
      } as unknown as ModuleManifest;
      expect(() => createModuleRegistry([broken])).toThrow(ModuleStartupError);
      expect(() => createModuleRegistry([broken])).toThrow("Task-Assigned");
    });
  });
});
