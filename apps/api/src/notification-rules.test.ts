// The organization's rules for notifications (#202): what each of the four
// values means for what a person sees, may change and is sent; who may set
// them, through the routes and in the database; and that the channels are a
// list anything can be added to.
import {
  type Cache,
  NOTIFICATION_CHANNELS,
  NOTIFICATION_DELIVERY_JOB,
  type QueuedJob,
  type RuntimeLogger,
  createModuleContext,
  defineModule,
  deliverNotification,
  openSetup,
  setModuleEnabled,
  syncMultiTenant,
  withOrgContext,
} from "@mediaapp/core/host";
import { NOTIFICATION_RULES, type NotificationRule } from "@mediaapp/shared";
import { sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import {
  TEST_ORIGIN,
  type TestDatabase,
  buildTestApp,
  cookiesFrom,
  createTestCache,
  createTestDatabase,
  testKind,
} from "./testing.ts";

const ORIGIN = { origin: TEST_ORIGIN };
const PASSWORD = "correct horse battery";
const RULES = "/api/organizations/current/notification-rules";
const TYPES = "/api/notifications/types";
const ASSIGNED = "projects.task_assigned";
const CHANGED = "projects.task_changed";

/** One type on by default, one off. */
const projects = defineModule({
  id: "projects",
  notifications: {
    task_assigned: { default: "on", scope: "organization", kind: testKind },
    task_changed: { default: "off", scope: "organization", kind: testKind },
  },
});

const quietLog: RuntimeLogger = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
  child: () => quietLog,
};

type Person = { id: string; cookie: string };
type Transaction = Parameters<Parameters<typeof withOrgContext>[2]>[0];

describe("the organization's rules for notifications", () => {
  let database: TestDatabase;
  let cache: Cache;
  let app: FastifyInstance;
  /** The same install, with a third channel. */
  let wider: FastifyInstance;
  let orgA: string;
  let orgB: string;
  /** The owner of both organizations. */
  let ana: Person;
  let admin: Person;
  /** Members: one without a choice, one who turned things on, one off. */
  let plain: Person;
  let chosenOn: Person;
  let chosenOff: Person;

  const services = () => ({ db: database.client.db, cache });

  const call = (
    method: "GET" | "PUT" | "POST" | "DELETE",
    url: string,
    { cookie }: { cookie: string },
    payload?: Record<string, unknown>,
    to = app,
  ) =>
    to.inject({
      method,
      url,
      headers: { ...ORIGIN, cookie },
      ...(payload ? { payload } : {}),
    });

  /** The same, for a call that must succeed. */
  const done = async (...args: Parameters<typeof call>) => {
    const response = await call(...args);
    if (response.statusCode >= 300) {
      throw new Error(`${args[1]}: ${response.statusCode} ${response.body}`);
    }
    return response.body === "" ? undefined : response.json();
  };

  const userId = async (email: string) => {
    const { rows } = await database.client.db.execute<{ id: string }>(
      sql`select id from auth.user where email = ${email}`,
    );
    return rows[0]?.id ?? "";
  };

  const join = async (name: string, role: string): Promise<Person> => {
    const email = `${name}@example.com`;
    const invitation = await done(
      "POST",
      "/api/organizations/current/invitations",
      ana,
      { email, role },
    );
    const link = new URLSearchParams(
      new URL(invitation.link, "http://app").hash.slice(1),
    );
    const joined = await app.inject({
      method: "POST",
      url: "/api/invitations/accept",
      headers: ORIGIN,
      payload: {
        org: link.get("org"),
        token: link.get("token"),
        name,
        password: PASSWORD,
      },
    });
    return {
      id: await userId(email),
      cookie: cookiesFrom(joined.headers["set-cookie"]),
    };
  };

  const workIn = (orgId: string) =>
    done("POST", "/api/session/organization", ana, { orgId });

  const setRule = (
    rule: NotificationRule,
    type = ASSIGNED,
    channel = "inbox",
  ) => done("PUT", `${RULES}/${type}/channels/${channel}`, ana, { rule });

  const choose = (
    person: Person,
    enabled: boolean,
    type = ASSIGNED,
    channel = "inbox",
  ) => call("PUT", `${TYPES}/${type}/channels/${channel}`, person, { enabled });

  /** What the page of `person` shows for one type. */
  const seen = async (person: Person, type = ASSIGNED, to = app) => {
    const { types } = (await done("GET", TYPES, person, undefined, to)) as {
      types: { type: string; settings: Record<string, unknown> }[];
    };
    return types.find((one) => one.type === type)?.settings;
  };

  const asUser = <T>(
    { id }: { id: string },
    work: (tx: Transaction) => Promise<T>,
    orgId = orgA,
  ) =>
    withOrgContext(database.client.db, orgId, async (tx) => {
      await tx.execute(sql`select set_config('app.user_id', ${id}, true)`);
      return work(tx);
    });

  /** Sends a notification as `projects` does, and delivers it. */
  const send = async (
    to: Person[],
    options: { type?: string; groupKey?: string; orgId?: string } = {},
  ) => {
    const { type = "task_assigned", groupKey, orgId = orgA } = options;
    const ctx = createModuleContext({
      services: services(),
      registry: app.modules,
      moduleId: "projects",
      orgId,
      log: quietLog,
    });
    await ctx.db.tx(() =>
      ctx.notify(type, {
        to: to.map(({ id }) => id),
        ...(groupKey ? { groupKey } : {}),
      }),
    );
    const { rows } = await withOrgContext(database.client.db, orgId, (tx) =>
      tx.execute<{ body: QueuedJob }>(
        sql`delete from core.outbox where name = ${NOTIFICATION_DELIVERY_JOB} returning body`,
      ),
    );
    for (const { body } of rows) {
      await deliverNotification(services(), app.modules, body);
    }
  };

  /** How many notifications each of `people` has. */
  const received = (people: Person[], orgId = orgA) =>
    Promise.all(
      people.map((person) =>
        asUser(
          person,
          async (tx) =>
            (await tx.execute(sql`select 1 from core.notifications`)).rows
              .length,
          orgId,
        ),
      ),
    );

  beforeAll(async () => {
    database = await createTestDatabase();
    cache = await createTestCache();
    await syncMultiTenant(database.client.db, true);
    app = buildTestApp(database.client, cache, { multiTenant: true }, {}, [
      projects,
    ]);
    wider = buildTestApp(
      database.client,
      cache,
      {
        multiTenant: true,
        notificationChannels: [
          ...NOTIFICATION_CHANNELS,
          { id: "pager", startsAt: () => "off" },
        ],
      },
      {},
      [projects],
    );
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
    orgA = setup.json().orgId;
    ana = {
      id: await userId("ana@example.com"),
      cookie: cookiesFrom(setup.headers["set-cookie"]),
    };
    admin = await join("admin", "admin");
    plain = await join("plain", "member");
    chosenOn = await join("on", "member");
    chosenOff = await join("off", "member");
    orgB = (
      await done("POST", "/api/organizations", ana, {
        name: "Beta",
        slug: "beta",
      })
    ).orgId;
    await workIn(orgA);
    for (const orgId of [orgA, orgB]) {
      await setModuleEnabled(services(), app.modules, orgId, "projects", true);
    }
  }, 60_000);

  afterAll(async () => {
    await app.close();
    await wider.close();
    cache.disconnect();
    await database.drop();
  });

  // Every test starts with no rule, choice, mute or notification.
  beforeEach(async () => {
    for (const orgId of [orgA, orgB]) {
      for (const person of [ana, admin, plain, chosenOn, chosenOff]) {
        await asUser(
          person,
          async (tx) => {
            await tx.execute(sql`delete from core.notifications`);
            await tx.execute(sql`delete from core.notification_preferences`);
            await tx.execute(sql`delete from core.notification_mutes`);
            await tx.execute(sql`delete from core.notification_email_choices`);
          },
          orgId,
        );
      }
      await asUser(
        ana,
        (tx) => tx.execute(sql`delete from core.notification_rules`),
        orgId,
      );
    }
  });

  it("start at what the module declared for the inbox, and optional for email", async () => {
    const { channels, types } = await done("GET", RULES, ana);
    expect(channels).toEqual(["inbox", "email"]);
    // Core's own types come first.
    expect(types[0].moduleId).toBe("core");
    expect(types.slice(-2)).toEqual([
      {
        type: ASSIGNED,
        moduleId: "projects",
        rules: { inbox: "on", email: "optional" },
      },
      {
        type: CHANGED,
        moduleId: "projects",
        rules: { inbox: "optional", email: "optional" },
      },
    ]);
    const optional = { enabled: false, fixed: false };
    expect(await seen(plain)).toEqual({
      inbox: { enabled: true, fixed: false },
      email: optional,
    });
    expect(await seen(plain, CHANGED)).toEqual({
      inbox: optional,
      email: optional,
    });
  });

  // For someone without a choice, who chose on, and who chose off.
  const MEANING: Record<
    NotificationRule,
    { fixed: boolean; enabled: [boolean, boolean, boolean] }
  > = {
    on: { fixed: false, enabled: [true, true, false] },
    optional: { fixed: false, enabled: [false, true, false] },
    required: { fixed: true, enabled: [true, true, true] },
    off: { fixed: true, enabled: [false, false, false] },
  };

  for (const rule of NOTIFICATION_RULES) {
    it(`mean the same for what is shown and what is sent: ${rule}`, async () => {
      const people = [plain, chosenOn, chosenOff];
      expect((await choose(chosenOn, true)).statusCode).toBe(200);
      expect((await choose(chosenOff, false)).statusCode).toBe(200);
      expect(await setRule(rule)).toEqual({ rule });

      const { fixed, enabled } = MEANING[rule];
      for (const [index, person] of people.entries()) {
        expect((await seen(person))?.inbox).toEqual({
          enabled: enabled[index],
          fixed,
        });
      }
      await send(people);
      expect(await received(people)).toEqual(enabled.map(Number));
      // The other type has its own rule.
      expect((await seen(plain, CHANGED))?.inbox).toEqual({
        enabled: false,
        fixed: false,
      });
    });
  }

  it("keep what a person chose for when they may choose again", async () => {
    await choose(chosenOff, false);
    await setRule("required");
    for (const enabled of [true, false]) {
      const refused = await choose(chosenOff, enabled);
      expect(refused.statusCode).toBe(409);
      expect(refused.json()).toEqual({
        code: "error.notification.fixed",
        params: { type: ASSIGNED, channel: "inbox" },
      });
    }
    await setRule("off");
    expect((await choose(chosenOff, true)).statusCode).toBe(409);
    await setRule("on");
    expect((await seen(chosenOff))?.inbox).toEqual({
      enabled: false,
      fixed: false,
    });
    await send([chosenOff]);
    expect(await received([chosenOff])).toEqual([0]);
  });

  it("deliver a required type about something a person stopped", async () => {
    await done("POST", "/api/notifications/mutes", plain, {
      groupKey: "task-1",
    });
    await send([plain], { groupKey: "task-1" });
    expect(await received([plain])).toEqual([0]);
    await setRule("required");
    await send([plain], { groupKey: "task-1" });
    expect(await received([plain])).toEqual([1]);
  });

  it("are one per channel: email's changes nothing in the inbox", async () => {
    await setRule("off", ASSIGNED, "email");
    await choose(plain, true, CHANGED, "email");
    expect(await seen(plain)).toEqual({
      inbox: { enabled: true, fixed: false },
      email: { enabled: false, fixed: true },
    });
    expect(await seen(plain, CHANGED)).toEqual({
      inbox: { enabled: false, fixed: false },
      email: { enabled: true, fixed: false },
    });
    await send([plain]);
    await send([plain], { type: "task_changed" });
    expect(await received([plain])).toEqual([1]);
  });

  it("are read and set by owners and admins only", async () => {
    for (const person of [ana, admin]) {
      expect((await call("GET", RULES, person)).statusCode).toBe(200);
      const url = `${RULES}/${ASSIGNED}/channels/inbox`;
      const set = await call("PUT", url, person, { rule: "required" });
      expect(set.statusCode).toBe(200);
      const refusals = [
        await call("GET", RULES, plain),
        await call("PUT", url, plain, { rule: "off" }),
      ];
      for (const refused of refusals) {
        expect(refused.statusCode).toBe(403);
        expect(refused.json().code).toBe("error.permission.denied");
      }
      expect((await seen(plain))?.inbox).toEqual({
        enabled: true,
        fixed: true,
      });
    }
    const anonymous = await app.inject({ method: "GET", url: RULES });
    expect(anonymous.statusCode).toBe(401);
  });

  it("are kept from a member's hand-written change by the database", async () => {
    await setRule("required");
    await asUser(plain, async (tx) => {
      const updated = await tx.execute(
        sql`update core.notification_rules set rule = 'off'`,
      );
      expect(updated.rowCount).toBe(0);
      const deleted = await tx.execute(
        sql`delete from core.notification_rules`,
      );
      expect(deleted.rowCount).toBe(0);
    });
    await expect(
      asUser(plain, (tx) =>
        tx.execute(
          sql`insert into core.notification_rules (org_id, type, channel, rule) values (${orgA}, ${CHANGED}, 'inbox', 'off')`,
        ),
      ),
    ).rejects.toThrow();
    expect((await seen(plain))?.inbox).toEqual({ enabled: true, fixed: true });
  });

  it("stay in their organization", async () => {
    await setRule("off");
    await choose(ana, true, CHANGED);
    await workIn(orgB);
    try {
      const { types } = await done("GET", RULES, ana);
      expect(types.at(-2).rules).toEqual({ inbox: "on", email: "optional" });
      expect((await seen(ana))?.inbox).toEqual({ enabled: true, fixed: false });
      expect((await seen(ana, CHANGED))?.inbox).toEqual({
        enabled: false,
        fixed: false,
      });
      await send([ana], { orgId: orgB });
      expect(await received([ana], orgB)).toEqual([1]);
    } finally {
      await workIn(orgA);
    }
    await send([ana]);
    expect(await received([ana])).toEqual([0]);

    // Nor by hand: an owner of both, working in the other one.
    await asUser(
      ana,
      async (tx) => {
        const read = await tx.execute(
          sql`select 1 from core.notification_rules`,
        );
        expect(read.rows).toEqual([]);
        const updated = await tx.execute(
          sql`update core.notification_rules set rule = 'on'`,
        );
        expect(updated.rowCount).toBe(0);
      },
      orgB,
    );
    await expect(
      asUser(
        ana,
        (tx) =>
          tx.execute(
            sql`insert into core.notification_rules (org_id, type, channel, rule) values (${orgA}, ${CHANGED}, 'inbox', 'off')`,
          ),
        orgB,
      ),
    ).rejects.toThrow();
  });

  it("have a column for a channel that is added", async () => {
    const table = await done("GET", RULES, ana, undefined, wider);
    expect(table.channels).toEqual(["inbox", "email", "pager"]);
    expect(table.types.at(-2).rules).toEqual({
      inbox: "on",
      email: "optional",
      pager: "off",
    });
    const pager = `${ASSIGNED}/channels/pager`;
    await done("PUT", `${RULES}/${pager}`, ana, { rule: "optional" }, wider);
    await done("PUT", `${TYPES}/${pager}`, plain, { enabled: true }, wider);
    expect(await seen(plain, ASSIGNED, wider)).toEqual({
      inbox: { enabled: true, fixed: false },
      email: { enabled: false, fixed: false },
      pager: { enabled: true, fixed: false },
    });

    // Without it, there is no such channel.
    for (const [url, person, body] of [
      [`${RULES}/${pager}`, ana, { rule: "on" }],
      [`${TYPES}/${pager}`, plain, { enabled: true }],
    ] as const) {
      const refused = await call("PUT", url, person, body);
      expect(refused.statusCode).toBe(404);
      expect(refused.json()).toEqual({
        code: "error.notification.channel_unknown",
        params: { channel: "pager" },
      });
    }
  });

  it("refuse an unknown type and an unknown value", async () => {
    const unknown = await call(
      "PUT",
      `${RULES}/projects.task_deleted/channels/inbox`,
      ana,
      { rule: "on" },
    );
    expect(unknown.statusCode).toBe(404);
    expect(unknown.json().code).toBe("error.notification.type_unknown");
    const value = await call(
      "PUT",
      `${RULES}/${ASSIGNED}/channels/inbox`,
      ana,
      {
        rule: "sometimes",
      },
    );
    expect(value.statusCode).toBe(400);
  });

  describe("how email reaches a person", () => {
    const FREQUENCY = "/api/notifications/email-frequency";

    /** A summary, chosen while summaries could be. */
    const chose = (person: Person, frequency: string) =>
      asUser(person, (tx) =>
        tx.execute(
          sql`insert into core.notification_email_choices (org_id, user_id, frequency) values (${orgA}, ${person.id}, ${frequency})
              on conflict (org_id, user_id) do update set frequency = excluded.frequency`,
        ),
      );

    it("is one for each, also for who chose a summary before", async () => {
      const shown = async () =>
        (await done("GET", TYPES, plain)).emailFrequency as string;
      expect(await shown()).toBe("each");
      for (const frequency of ["daily", "weekly"]) {
        await chose(plain, frequency);
        expect(await shown()).toBe("each");
      }
      expect(
        await done("PUT", FREQUENCY, plain, { emailFrequency: "each" }),
      ).toEqual({ emailFrequency: "each" });
      // No summary can be chosen until there are any.
      for (const emailFrequency of ["daily", "weekly", "hourly"]) {
        const refused = await call("PUT", FREQUENCY, plain, { emailFrequency });
        expect(refused.statusCode).toBe(400);
      }
    });

    it("is theirs alone, for an owner too", async () => {
      await chose(plain, "daily");
      await asUser(ana, async (tx) => {
        const read = await tx.execute(
          sql`select 1 from core.notification_email_choices`,
        );
        expect(read.rows).toEqual([]);
        const updated = await tx.execute(
          sql`update core.notification_email_choices set frequency = 'weekly'`,
        );
        expect(updated.rowCount).toBe(0);
      });
      await expect(
        asUser(ana, (tx) =>
          tx.execute(
            sql`insert into core.notification_email_choices (org_id, user_id, frequency) values (${orgA}, ${chosenOn.id}, 'weekly')`,
          ),
        ),
      ).rejects.toThrow();
    });
  });
});
