// The daily and the weekly summary (#202): when one is sent, what is in it
// and for whom, and that whatever runs again sends nothing twice. Times are
// given to the job, so no test waits. The transport is a fake passed in.
import { randomUUID } from "node:crypto";
import {
  type Cache,
  EMAIL_SEND_JOB,
  type EmailMessage,
  EmailError,
  type EmailService,
  type NotificationDelivery,
  type QueuedJob,
  type RuntimeLogger,
  SUMMARY_LISTED,
  coreDailyJobs,
  coreEmailKinds,
  createWorkspace,
  defineModule,
  deliverNotification,
  openSetup,
  queueNotificationSummaries,
  sendQueuedEmail,
  setModuleEnabled,
  syncMultiTenant,
  withOrgContext,
} from "@mediaapp/core/host";
import type {
  EmailFrequency,
  NotificationRule,
  NotificationSummaryTimes,
} from "@mediaapp/shared";
import { sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import {
  TEST_KEY,
  TEST_ORIGIN,
  type TestDatabase,
  buildTestApp,
  cookiesFrom,
  createTestCache,
  createTestDatabase,
  insertBareOrganization,
} from "./testing.ts";

const PUBLIC_URL = "https://media.example.com";
const SHARED = "notes.note_shared";
const PLANNED = "notes.note_planned";
const RETURNED = "core.workflow_item_returned";
const TIMES = "/api/organizations/current/notification-summaries";
const RULES = "/api/organizations/current/notification-rules";

const line = {
  en: "{{actor}} shared the note “{{title}}” with you",
  ar: "شارك {{actor}} معك الملاحظة «{{title}}»",
};

const notes = defineModule({
  id: "notes",
  notifications: {
    note_shared: {
      default: "on",
      scope: "organization",
      kind: { line, to: ({ noteId }) => `/notes/list?note=${String(noteId)}` },
    },
    note_planned: {
      default: "on",
      scope: "workspace",
      kind: { line, to: () => "/notes/plan" },
    },
  },
});

/** A logger that keeps every line, to look for what must never be logged. */
function capturingLog() {
  const lines: unknown[] = [];
  const keep = (fields: object, message?: string): void => {
    lines.push({ fields, message });
  };
  const log: RuntimeLogger = {
    debug: keep,
    info: keep,
    warn: keep,
    error: keep,
    child: () => log,
  };
  return { log, text: () => JSON.stringify(lines) };
}

/** Without the marks that keep a name's own direction. */
const plain = (text = "") => text.replaceAll(/[\u2068\u2069]/g, "");

/** The titles of the notes a summary names, in their order. */
const titlesIn = (message: EmailMessage | undefined) =>
  [...plain(message?.text).matchAll(/“([^”]+)”/g)].map(([, title]) => title);

type Person = { id: string; email: string };

describe("summaries of notifications by email", () => {
  let database: TestDatabase;
  let cache: Cache;
  let app: FastifyInstance;
  let orgA: string;
  let orgB: string;
  /** The owner of the first organization, who causes what is sent. */
  let zainab: Person;
  let cookie: string;

  const db = () => database.client.db;
  const working: EmailService = {
    status: "configured",
    transport: { send: async () => ({ messageId: "<x@example.com>" }) },
    domain: "example.com",
  };

  const addPerson = async (
    frequency: EmailFrequency,
    { locale = "en" as string | null, name = "ben", orgs = [orgA] } = {},
  ): Promise<Person> => {
    const id = randomUUID();
    const email = `${name}-${id.slice(0, 8)}@example.com`;
    await db().execute(
      sql`insert into auth.user (id, name, email, email_verified, locale)
          values (${id}, ${name}, ${email}, true, ${locale})`,
    );
    for (const orgId of orgs) {
      await withOrgContext(db(), orgId, (tx) =>
        tx.execute(
          sql`insert into core.membership (org_id, user_id, role) values (${orgId}, ${id}, 'member')`,
        ),
      );
      await choose({ id, email }, frequency, orgId);
    }
    return { id, email };
  };

  const asPerson = (
    { id }: Person,
    query: ReturnType<typeof sql>,
    orgId = orgA,
  ) =>
    withOrgContext(db(), orgId, async (tx) => {
      await tx.execute(sql`select set_config('app.user_id', ${id}, true)`);
      return tx.execute(query);
    });

  const choose = (person: Person, frequency: EmailFrequency, orgId = orgA) =>
    asPerson(
      person,
      sql`insert into core.notification_email_choices (org_id, user_id, frequency)
          values (${orgId}, ${person.id}, ${frequency})
          on conflict (org_id, user_id) do update set frequency = excluded.frequency`,
      orgId,
    );

  const asAdministrator = (orgId: string, query: ReturnType<typeof sql>) =>
    withOrgContext(db(), orgId, async (tx) => {
      await tx.execute(sql`select set_config('app.whole_org', 'on', true)`);
      return tx.execute(query);
    });

  const setRule = (
    rule: NotificationRule,
    { type = SHARED, channel = "email", orgId = orgA } = {},
  ) =>
    asAdministrator(
      orgId,
      sql`insert into core.notification_rules (org_id, type, channel, rule)
          values (${orgId}, ${type}, ${channel}, ${rule})
          on conflict (org_id, type, channel) do update set rule = excluded.rule`,
    );

  const setTimes = (
    { hour, timeZone, weekday }: NotificationSummaryTimes,
    orgId = orgA,
  ) =>
    asAdministrator(
      orgId,
      sql`insert into core.notification_summary_times (org_id, hour, time_zone, weekday)
          values (${orgId}, ${hour}, ${timeZone}, ${weekday})
          on conflict (org_id) do update
            set hour = excluded.hour, time_zone = excluded.time_zone, weekday = excluded.weekday`,
    );

  const jobTo = (
    to: Person[],
    changes: Partial<NotificationDelivery> = {},
    orgId = orgA,
  ) => ({
    orgId,
    data: {
      sourceId: randomUUID(),
      moduleId: "notes",
      type: SHARED,
      to: to.map(({ id }) => id),
      teams: [],
      actorId: zainab.id,
      params: { title: "Lighting plan" },
      target: { route: "note", params: { noteId: "n1" } },
      groupKey: null,
      workspaceId: null,
      ...changes,
    } satisfies NotificationDelivery,
  });
  type Delivery = ReturnType<typeof jobTo>;

  const deliver = (job: Delivery) =>
    deliverNotification(
      { db: db(), cache, encryptionKey: TEST_KEY, email: working },
      app.modules,
      job,
    );

  /** Runs `work` past Row-Level Security, to set what only time sets. */
  const asOwner = async (query: ReturnType<typeof sql>) => {
    await db().execute(
      sql`alter table core.notification_summary_items no force row level security`,
    );
    try {
      return await db().execute(query);
    } finally {
      await db().execute(
        sql`alter table core.notification_summary_items force row level security`,
      );
    }
  };

  /** Delivers a notification as if at `at`; gives the job. */
  const deliverAt = async (
    at: string,
    to: Person[],
    changes: Partial<NotificationDelivery> = {},
    orgId = orgA,
  ): Promise<Delivery> => {
    const job = jobTo(to, changes, orgId);
    await deliver(job);
    await asOwner(
      sql`update core.notification_summary_items set created_at = ${at}::timestamptz
          where source_id = ${job.data.sourceId}`,
    );
    return job;
  };

  const read = (person: Person, job: Delivery) =>
    asPerson(
      person,
      sql`update core.notifications set read_at = now() where source_id = ${job.data.sourceId}`,
    );

  /** Runs `work` while the database refuses to write an email down. */
  const refusingEmails = async <T>(work: () => Promise<T>): Promise<T> => {
    await db().execute(
      sql`alter table core.email_deliveries add constraint refused check (type <> 'notification_summary') not valid`,
    );
    try {
      return await work();
    } finally {
      await db().execute(
        sql`alter table core.email_deliveries drop constraint refused`,
      );
    }
  };

  /** Runs the job at a moment; gives how many summaries it queued. */
  const at = (now: string) =>
    queueNotificationSummaries(db(), TEST_KEY, { now: new Date(now) });

  const takeEmails = async (orgId = orgA) =>
    (
      await withOrgContext(db(), orgId, (tx) =>
        tx.execute<{ body: QueuedJob }>(
          sql`delete from core.outbox where name = ${EMAIL_SEND_JOB} returning body`,
        ),
      )
    ).rows.map(({ body }) => body);

  const run = async (
    jobs: readonly QueuedJob[],
    { log = capturingLog().log, fail = false } = {},
  ): Promise<{ sent: EmailMessage[]; outcomes: string[] }> => {
    const sent: EmailMessage[] = [];
    const outcomes: string[] = [];
    for (const job of jobs) {
      outcomes.push(
        await sendQueuedEmail(
          {
            db: db(),
            encryptionKey: TEST_KEY,
            email: {
              ...working,
              transport: {
                send: async (message) => {
                  if (fail) {
                    throw new EmailError("connect", true);
                  }
                  sent.push(message);
                  return { messageId: "<x@example.com>" };
                },
              },
            },
            kinds: coreEmailKinds({
              db: db(),
              publicUrl: PUBLIC_URL,
              registry: app.modules,
            }),
            log,
          },
          job,
        ),
      );
    }
    return { sent, outcomes };
  };

  const sendAll = async (orgId = orgA) =>
    (await run(await takeEmails(orgId))).sent;

  /** What is sent when the job runs at `now`. */
  const sentAt = async (now: string, orgId = orgA) => {
    await at(now);
    return sendAll(orgId);
  };

  const waiting = async () =>
    (
      await asOwner(
        sql`select 1 from core.notification_summary_items where email_id is null`,
      )
    ).rows.length;

  /** Someone who signed up through an invitation, with their session. */
  const join = async (name: string, role: string) => {
    const email = `${name}@example.com`;
    const invited = await inject(
      "POST",
      "/api/organizations/current/invitations",
      cookie,
      { email, role },
    );
    const link = new URLSearchParams(
      new URL(invited.json().link, PUBLIC_URL).hash.slice(1),
    );
    const joined = await inject("POST", "/api/invitations/accept", "", {
      org: link.get("org"),
      token: link.get("token"),
      name,
      password: "correct horse battery",
    });
    const { rows } = await db().execute<{ id: string }>(
      sql`select id from auth.user where email = ${email}`,
    );
    return {
      id: rows[0]?.id ?? "",
      email,
      cookie: cookiesFrom(joined.headers["set-cookie"]),
    };
  };

  const inject = (
    method: "GET" | "PATCH" | "POST",
    url: string,
    cookies: string,
    payload?: object,
  ) =>
    app.inject({
      method,
      url,
      headers: { origin: TEST_ORIGIN, cookie: cookies },
      ...(payload ? { payload } : {}),
    });

  beforeAll(async () => {
    database = await createTestDatabase();
    cache = await createTestCache();
    await syncMultiTenant(db(), true);
    app = buildTestApp(
      database.client,
      cache,
      { multiTenant: true, email: working },
      {},
      [notes],
    );
    const setup = await app.inject({
      method: "POST",
      url: "/api/setup",
      headers: { origin: TEST_ORIGIN },
      payload: {
        token: await openSetup(db()),
        email: "zainab@example.com",
        name: "Zainab Mostafavi",
        password: "correct horse battery",
        organization: { name: "Northern <Studio>", slug: "north" },
      },
    });
    orgA = setup.json().orgId;
    cookie = cookiesFrom(setup.headers["set-cookie"]);
    const { rows } = await db().execute<{ id: string }>(
      sql`select id from auth.user where email = 'zainab@example.com'`,
    );
    zainab = { id: rows[0]?.id ?? "", email: "zainab@example.com" };
    orgB = randomUUID();
    await withOrgContext(db(), orgB, (tx) =>
      insertBareOrganization(tx, orgB, "south", "Southern Studio"),
    );
    for (const orgId of [orgA, orgB]) {
      await setModuleEnabled(
        { db: db(), cache },
        app.modules,
        orgId,
        "notes",
        true,
      );
    }
  });

  beforeEach(async () => {
    await asOwner(sql`delete from core.notification_summary_items`);
    for (const orgId of [orgA, orgB]) {
      await asAdministrator(
        orgId,
        sql`delete from core.notification_summary_times`,
      );
      await withOrgContext(db(), orgId, (tx) =>
        tx.execute(sql`delete from core.outbox`),
      );
      for (const type of [SHARED, PLANNED]) {
        await setRule("on", { type, orgId });
        await setRule("on", { type, orgId, channel: "inbox" });
      }
    }
  });

  afterAll(async () => {
    await app?.close();
    cache?.disconnect();
    await database?.drop();
  });

  // Monday is 2027-03-01; the rest of that week follows.
  describe("is sent", () => {
    it("at 08:00 in UTC, and on Monday, until the organization says otherwise", async () => {
      const daily = await addPerson("daily");
      const weekly = await addPerson("weekly");
      await deliverAt("2027-03-03T10:00:00Z", [daily, weekly]);
      await deliverAt("2027-03-03T11:00:00Z", [daily, weekly]);
      expect(await at("2027-03-04T07:59:59Z")).toBe(0);
      const day = await sentAt("2027-03-04T08:00:00Z");
      expect(day.map(({ to }) => to)).toEqual([daily.email]);
      expect(plain(day[0]?.subject)).toBe(
        "Your daily summary from Northern <Studio>",
      );
      // Nothing more until there is something more.
      expect(await at("2027-03-05T08:00:00Z")).toBe(0);
      expect(await at("2027-03-08T07:45:00Z")).toBe(0);
      const week = await sentAt("2027-03-08T08:00:00Z");
      expect(week.map(({ to }) => to)).toEqual([weekly.email]);
      expect(plain(week[0]?.subject)).toBe(
        "Your weekly summary from Northern <Studio>",
      );
      for (const message of [...day, ...week]) {
        expect(message.text.match(/Lighting plan/g)).toHaveLength(2);
      }
    });

    it("at the organization's hour, in its time zone, on its day", async () => {
      await setTimes({ hour: 17, timeZone: "Asia/Kathmandu", weekday: 4 });
      const daily = await addPerson("daily");
      const weekly = await addPerson("weekly");
      // 17:00 there is 11:15 in UTC.
      await deliverAt("2027-03-02T11:14:00Z", [daily, weekly]);
      await deliverAt("2027-03-02T11:15:00Z", [daily, weekly]);
      expect(await at("2027-03-02T11:00:00Z")).toBe(0);
      const first = await sentAt("2027-03-02T11:15:00Z");
      expect(first.map(({ to }) => to)).toEqual([daily.email]);
      expect(first[0]?.text.match(/Lighting plan/g)).toHaveLength(1);
      expect(await sentAt("2027-03-03T11:15:00Z")).toHaveLength(1);
      expect(await at("2027-03-04T11:00:00Z")).toBe(0);
      const week = await sentAt("2027-03-04T11:15:00Z");
      expect(week.map(({ to }) => to)).toEqual([weekly.email]);
      expect(week[0]?.text.match(/Lighting plan/g)).toHaveLength(2);
    });

    it("at the same hour when the clocks change", async () => {
      await setTimes({ hour: 8, timeZone: "Europe/Berlin", weekday: 1 });
      const person = await addPerson("daily");
      // The clocks go forward on 28 March 2027 and back on 31 October.
      for (const [written, early, due] of [
        ["2027-03-27T07:30:00Z", "2027-03-28T05:45:00Z", "2027-03-28T06:00Z"],
        ["2027-10-30T06:30:00Z", "2027-10-31T06:45:00Z", "2027-10-31T07:00Z"],
      ] as const) {
        await deliverAt(written, [person]);
        expect(await at(early)).toBe(0);
        expect(await sentAt(due)).toHaveLength(1);
      }
    });

    it("once at an hour the clocks skip or repeat", async () => {
      await setTimes({ hour: 2, timeZone: "Europe/Berlin", weekday: 1 });
      const person = await addPerson("daily");
      for (const [written, moments, sent] of [
        // 02:00 is not there: 03:00 is 01:00 in UTC.
        [
          "2027-03-27T12:00:00Z",
          ["2027-03-28T00:45:00Z", "2027-03-28T01:00:00Z"],
          [0, 1],
        ],
        // 02:00 comes twice, at 00:00 and 01:00 in UTC.
        [
          "2027-10-30T12:00:00Z",
          ["2027-10-31T00:00:00Z", "2027-10-31T01:00:00Z"],
          [0, 1],
        ],
      ] as const) {
        await deliverAt(written, [person]);
        const queued: number[] = [];
        for (const moment of moments) queued.push(await at(moment));
        expect(queued).toEqual([...sent]);
        await takeEmails();
      }
    });

    it("late rather than never, after a run was missed", async () => {
      const person = await addPerson("daily");
      await deliverAt("2027-03-02T10:00:00Z", [person]);
      await deliverAt("2027-03-04T10:00:00Z", [person]);
      const [late, ...more] = await sentAt("2027-03-05T14:15:00Z");
      expect(more).toEqual([]);
      expect(late?.text.match(/Lighting plan/g)).toHaveLength(2);
    });

    it("by a job that looks every quarter of an hour", async () => {
      const person = await addPerson("daily");
      await deliverAt("2027-01-01T00:00:00Z", [person]);
      await asOwner(
        sql`update core.notification_summary_items set created_at = now() - interval '2 days'`,
      );
      const job = coreDailyJobs(db(), {
        emailRecordRetentionDays: 90,
        encryptionKey: TEST_KEY,
      }).find(({ name }) => name === "core.notification-summaries");
      expect(job?.at).toBe("every quarter of an hour");
      expect(await job?.run()).toBe(1);
      expect(await sendAll()).toHaveLength(1);
    });
  });

  describe("holds", () => {
    const DUE = "2027-03-04T08:00:00Z";

    it("what is unread, and what went to email only", async () => {
      const person = await addPerson("daily");
      const title = (name: string) => ({ params: { title: name } });
      const first = await deliverAt(
        "2027-03-03T09:00:00Z",
        [person],
        title("Read before"),
      );
      const second = await deliverAt(
        "2027-03-03T10:00:00Z",
        [person],
        title("Read just now"),
      );
      await deliverAt("2027-03-03T11:00:00Z", [person], title("Unread"));
      await setRule("off", { channel: "inbox" });
      await deliverAt("2027-03-03T12:00:00Z", [person], title("Only email"));
      await read(person, first);
      await at(DUE);
      // Read between the hour and the sending.
      await read(person, second);
      const [message] = await sendAll();
      const titles = titlesIn(message);
      expect(titles).toEqual(["Only email", "Unread"]);
      expect(message?.html).not.toContain("Read");
    });

    it("nothing, and is not sent, when there are none", async () => {
      const person = await addPerson("daily");
      const job = await deliverAt("2027-03-03T09:00:00Z", [person]);
      await read(person, job);
      expect(await at(DUE)).toBe(0);
      expect(await waiting()).toBe(0);
      // And when the last is read before the sending.
      const late = await deliverAt("2027-03-04T09:00:00Z", [person]);
      expect(await at("2027-03-05T08:00:00Z")).toBe(1);
      await read(person, late);
      const { sent, outcomes } = await run(await takeEmails());
      expect(sent).toEqual([]);
      expect(outcomes).toEqual(["failed"]);
    });

    it("only what the email channel reaches them with", async () => {
      const person = await addPerson("daily");
      const off = await addPerson("daily");
      await asPerson(
        off,
        sql`insert into core.notification_preferences (org_id, user_id, type, channel, enabled)
            values (${orgA}, ${off.id}, ${SHARED}, 'email', false)`,
      );
      await deliverAt("2027-03-03T09:00:00Z", [person, off]);
      expect((await sentAt(DUE)).map(({ to }) => to)).toEqual([person.email]);

      await setRule("off");
      await deliverAt("2027-03-04T09:00:00Z", [person, off]);
      expect(await at("2027-03-05T08:00:00Z")).toBe(0);

      await setRule("required");
      await deliverAt("2027-03-05T09:00:00Z", [person, off]);
      const required = await sentAt("2027-03-06T08:00:00Z");
      expect(new Set(required.map(({ to }) => to))).toEqual(
        new Set([person.email, off.email]),
      );
      // Nobody gets one for each besides.
      expect(await sendAll()).toEqual([]);
    });

    for (const [locale, said] of [
      [
        "en",
        {
          lang: '<html lang="en" dir="ltr">',
          days: ["Wednesday, March 3, 2027", "Tuesday, March 2, 2027"],
          line: "- Zainab Mostafavi sent “Lighting <b>plan</b>” back to you, at step 3",
          inbox: "Open the inbox:",
          settings: "Your notification settings in Northern <Studio>:",
        },
      ],
      [
        "ar",
        {
          lang: '<html lang="ar" dir="rtl">',
          days: ["الأربعاء، 3 مارس 2027", "الثلاثاء، 2 مارس 2027"],
          line: "- أعاد إليك Zainab Mostafavi «Lighting <b>plan</b>»، عند الخطوة 3",
          inbox: "فتح صفحة الإشعارات:",
          settings: "إعدادات إشعاراتك في Northern <Studio>:",
        },
      ],
    ] as const) {
      it(`each line with its link, by day, newest first, and both links: ${locale}`, async () => {
        const person = await addPerson("daily", { locale });
        // 22:30 in UTC is the next day in Riyadh.
        await setTimes({ hour: 11, timeZone: "Asia/Riyadh", weekday: 1 });
        await setRule("on", { type: RETURNED });
        const ids = {
          n1: "0198f2c4-7b8e-7a51-9b3c-2f4d6e8a0f91",
          n2: "0198f2c4-7b8e-7a51-9b3c-2f4d6e8a0f92",
          n3: "0198f2c4-7b8e-7a51-9b3c-2f4d6e8a0f93",
        };
        const target = (id: keyof typeof ids) => ({
          moduleId: "core",
          type: RETURNED,
          params: {
            item: "Lighting <b>plan</b>",
            step: 3,
            note: "First <i>line</i>\nsecond line",
          },
          target: { route: "item", params: { itemId: ids[id] } },
        });
        await deliverAt("2027-03-02T20:30:00Z", [person], target("n1"));
        await deliverAt("2027-03-02T22:30:00Z", [person], target("n2"));
        await deliverAt("2027-03-03T10:00:00Z", [person], target("n3"));
        const [message] = await sentAt("2027-03-04T08:00:00Z");
        const text = plain(message?.text);
        const note = (id: keyof typeof ids) =>
          `${PUBLIC_URL}/items/${ids[id]}?org=${orgA}`;
        const entry = (id: keyof typeof ids) => [
          said.line,
          "  First <i>line</i>",
          "  second line",
          `  ${note(id)}`,
          "",
        ];
        expect(text.split("\n")).toEqual([
          plain(message?.subject),
          "",
          said.days[0],
          "",
          ...entry("n3"),
          ...entry("n2"),
          said.days[1],
          "",
          ...entry("n1"),
          said.inbox,
          `${PUBLIC_URL}/inbox?org=${orgA}`,
          "",
          said.settings,
          `${PUBLIC_URL}/account/notifications?org=${orgA}`,
          "",
        ]);
        const html = message?.html ?? "";
        expect(html).toContain(said.lang);
        expect(html).not.toMatch(/<b>|<i>/);
        expect(html).toContain("First &lt;i&gt;line&lt;/i&gt;<br>second line");
        expect(
          [...html.matchAll(/href="([^"]+)"/g)].map(([, to]) => to),
        ).toEqual(
          [
            ...(["n3", "n2", "n1"] as const).map(note),
            `${PUBLIC_URL}/inbox?org=${orgA}`,
            `${PUBLIC_URL}/account/notifications?org=${orgA}`,
          ].map((to) => to.replaceAll("&", "&amp;")),
        );
      });
    }

    it("the newest 100 and how many more, and every one that is only there", async () => {
      const person = await addPerson("daily");
      const more = 2;
      const job = await deliverAt("2027-03-01T09:00:00Z", [person], {
        params: { title: "Newest" },
      });
      await setRule("off", { channel: "inbox" });
      await deliverAt("2027-02-27T09:00:00Z", [person], {
        params: { title: "Only email" },
      });
      // The same again, each a minute older than the last, in the inbox too.
      const copies = SUMMARY_LISTED - 2 + more;
      await asOwner(sql`
        insert into core.notification_summary_items
          (org_id, user_id, source_id, frequency, type, module_id, actor_id, params, target, created_at)
        select org_id, user_id, gen_random_uuid(), frequency, type, module_id, actor_id,
               jsonb_build_object('title', 'Copy ' || n), target, created_at - make_interval(mins => n)
          from core.notification_summary_items, generate_series(1, ${copies}::int) as n
         where source_id = ${job.data.sourceId}`);
      await withOrgContext(db(), orgA, async (tx) => {
        await tx.execute(
          sql`select set_config('app.notification_delivery', 'on', true)`,
        );
        await tx.execute(sql`
          insert into core.notifications (org_id, user_id, type, module_id, params, source_id)
          select org_id, user_id, type, module_id, params, source_id
            from core.notification_summary_items
           where user_id = ${person.id} and params->>'title' like 'Copy%'`);
      });
      const [message] = await sentAt("2027-03-02T08:00:00Z");
      const titles = titlesIn(message);
      expect(titles).toHaveLength(SUMMARY_LISTED);
      expect(titles[0]).toBe("Newest");
      expect(titles.at(-1)).toBe("Only email");
      expect(titles.at(-2)).toBe(`Copy ${copies - more}`);
      expect(message?.text).toContain(
        "2 more unread notifications are in your inbox.",
      );
    });
  });

  describe("when the choice changes", () => {
    it("what waits goes out in the summary it waits for, and the rest as chosen", async () => {
      const person = await addPerson("weekly");
      await deliverAt("2027-03-02T09:00:00Z", [person], {
        params: { title: "For the week" },
      });
      await choose(person, "daily");
      await deliverAt("2027-03-02T10:00:00Z", [person], {
        params: { title: "For the day" },
      });
      await choose(person, "each");
      await deliver(jobTo([person], { params: { title: "At once" } }));
      const now = await sendAll();
      expect(now.map(({ subject }) => plain(subject))).toEqual([
        "Zainab Mostafavi shared the note “At once” with you",
      ]);
      const day = await sentAt("2027-03-03T08:00:00Z");
      expect(day).toHaveLength(1);
      expect(day[0]?.text).toContain("For the day");
      expect(day[0]?.text).not.toContain("For the week");
      const week = await sentAt("2027-03-08T08:00:00Z");
      expect(week).toHaveLength(1);
      expect(week[0]?.text).toContain("For the week");
    });

    it("a delivery that runs again sends neither twice", async () => {
      const each = await addPerson("each");
      const daily = await addPerson("daily");
      const job = await deliverAt("2027-03-02T09:00:00Z", [each, daily]);
      await choose(each, "daily");
      await choose(daily, "each");
      await deliver(job);
      expect(await waiting()).toBe(1);
      expect((await sendAll()).map(({ to }) => to)).toEqual([each.email]);
      expect(
        (await sentAt("2027-03-03T08:00:00Z")).map(({ to }) => to),
      ).toEqual([daily.email]);
      // Not once its summary has been sent either.
      await deliver(job);
      await choose(daily, "daily");
      await deliver(job);
      expect(await waiting()).toBe(0);
      expect(await sendAll()).toEqual([]);
    });
  });

  describe("sends nothing twice", () => {
    it("with two runs at once, or one after the other", async () => {
      const people = [await addPerson("daily"), await addPerson("daily")];
      await deliverAt("2027-03-02T09:00:00Z", people);
      const now = "2027-03-03T08:00:00Z";
      const queued = await Promise.all([at(now), at(now), at(now)]);
      expect(queued.sort()).toEqual([0, 0, 2]);
      expect(await at("2027-03-03T08:15:00Z")).toBe(0);
      const jobs = await takeEmails();
      expect(jobs).toHaveLength(2);
      const { outcomes } = await run([...jobs, ...jobs]);
      expect(outcomes).toEqual(["sent", "sent", "skipped", "skipped"]);
    });

    it("and nothing is lost, when a run or a send fails", async () => {
      const person = await addPerson("daily");
      await deliverAt("2027-03-02T09:00:00Z", [person]);
      await refusingEmails(() =>
        expect(at("2027-03-03T08:00:00Z")).rejects.toThrow(),
      );
      expect(await waiting()).toBe(1);
      expect(await at("2027-03-03T08:15:00Z")).toBe(1);
      const jobs = await takeEmails();
      await expect(run(jobs, { fail: true })).rejects.toThrow();
      const { sent } = await run(jobs);
      expect(sent).toHaveLength(1);
      expect(sent[0]?.text).toContain("Lighting plan");
    });

    it("what was seen too late for a summary waits for the next", async () => {
      const person = await addPerson("daily");
      await deliverAt("2027-03-02T09:00:00Z", [person]);
      expect(await sentAt("2027-03-03T08:00:00Z")).toHaveLength(1);
      await deliverAt("2027-03-03T07:59:59Z", [person]);
      expect(await at("2027-03-03T08:15:00Z")).toBe(0);
      expect(await sentAt("2027-03-04T08:00:00Z")).toHaveLength(1);
    });
  });

  it("leaves out someone who left, and what they lost since", async () => {
    const workspace = await createWorkspace(db(), orgA, "Sport");
    const left = await addPerson("daily");
    const leaving = await addPerson("daily");
    const moved = await addPerson("daily");
    const onlyThere = await addPerson("daily");
    const join = (person: Person) =>
      asAdministrator(
        orgA,
        sql`insert into core.workspace_members (org_id, workspace_id, user_id, role_id)
            select ${orgA}, ${workspace.id}, ${person.id}, id from core.workspace_roles where key = 'contributor'`,
      );
    const leave = (person: Person) =>
      withOrgContext(db(), orgA, (tx) =>
        tx.execute(
          sql`delete from core.membership where user_id = ${person.id}`,
        ),
      );
    await join(moved);
    await join(onlyThere);
    await deliverAt("2027-03-02T09:00:00Z", [left, leaving, moved]);
    await deliverAt("2027-03-02T10:00:00Z", [moved, onlyThere], {
      type: PLANNED,
      workspaceId: workspace.id,
      params: { title: "Sport plan" },
    });
    await leave(left);
    expect(await at("2027-03-03T08:00:00Z")).toBe(3);
    await leave(leaving);
    await asAdministrator(
      orgA,
      sql`delete from core.workspace_members where workspace_id = ${workspace.id}`,
    );
    const { sent, outcomes } = await run(await takeEmails());
    expect(outcomes.sort()).toEqual(["failed", "failed", "sent"]);
    expect(sent.map(({ to }) => to)).toEqual([moved.email]);
    expect(sent[0]?.text).toContain("Lighting plan");
    expect(sent[0]?.text).not.toContain("Sport");

    // Nor is anything of a module that is off.
    await deliverAt("2027-03-04T09:00:00Z", [moved]);
    await at("2027-03-05T08:00:00Z");
    const services = { db: db(), cache };
    await setModuleEnabled(services, app.modules, orgA, "notes", false);
    try {
      expect(await sendAll()).toEqual([]);
    } finally {
      await setModuleEnabled(services, app.modules, orgA, "notes", true);
    }
  });

  it("keeps each organization's apart", async () => {
    const person = await addPerson("daily", { orgs: [orgA, orgB] });
    await setTimes({ hour: 20, timeZone: "UTC", weekday: 1 }, orgB);
    await deliverAt("2027-03-02T09:00:00Z", [person], {
      params: { title: "Northern plan" },
    });
    await deliverAt(
      "2027-03-02T09:00:00Z",
      [person],
      { params: { title: "Southern plan" }, actorId: null },
      orgB,
    );
    expect(await at("2027-03-02T20:00:00Z")).toBe(1);
    expect(await sendAll(orgA)).toEqual([]);
    const [south] = await sendAll(orgB);
    expect(south?.text).toContain("Southern plan");
    expect(south?.text).not.toContain("Northern plan");
    expect(south?.text).toContain(`/inbox?org=${orgB}`);
    const [north] = await sentAt("2027-03-03T08:00:00Z");
    expect(north?.text).toContain("Northern plan");
    expect(north?.text).not.toContain("Southern plan");

    // What waits is its recipient's alone.
    await deliverAt("2027-03-04T09:00:00Z", [person]);
    const items = sql`select 1 from core.notification_summary_items where email_id is null`;
    expect((await asPerson(person, items)).rows).toHaveLength(1);
    expect((await asPerson(person, items, orgB)).rows).toEqual([]);
    expect((await asPerson(zainab, items)).rows).toEqual([]);
  });

  it("puts nothing of it in the job, the record or the log", async () => {
    const person = await addPerson("daily");
    await deliverAt("2027-03-02T09:00:00Z", [person], {
      params: { title: "Secret plan", note: "Do not tell" },
    });
    await at("2027-03-03T08:00:00Z");
    const jobs = await takeEmails();
    const captured = capturingLog();
    await expect(
      run(jobs, { log: captured.log, fail: true }),
    ).rejects.toThrow();
    await run(jobs, { log: captured.log });
    const { rows } = await withOrgContext(db(), orgA, (tx) =>
      tx.execute<{ row: string }>(
        sql`select to_jsonb(d) - 'recipient' as row from core.email_deliveries d
            where recipient = ${person.email}`,
      ),
    );
    expect(rows).toHaveLength(1);
    for (const kept of [
      JSON.stringify(jobs),
      JSON.stringify(rows),
      captured.text(),
    ]) {
      expect(kept).not.toMatch(/Secret|tell|Zainab|Studio|org=/);
      expect(kept).not.toContain(person.id);
    }
    expect(JSON.stringify(jobs) + captured.text()).not.toContain(person.email);

    // A run that fails names the fault, and quotes no address.
    await deliverAt("2027-03-04T09:00:00Z", [person]);
    const failure = await refusingEmails(() =>
      at("2027-03-05T08:00:00Z").then(
        () => undefined,
        (error: unknown) => error as Error,
      ),
    );
    expect(failure?.stack).toContain("refused");
    expect(failure?.stack).not.toContain(person.email);
    expect(failure?.cause).toBeUndefined();
  });

  it("forgets what a summary held some days after it was sent", async () => {
    const person = await addPerson("daily");
    await deliverAt("2027-03-02T09:00:00Z", [person]);
    await sentAt("2027-03-03T08:00:00Z");
    const held = async () =>
      (await asOwner(sql`select 1 from core.notification_summary_items`)).rows
        .length;
    await at("2027-03-03T08:15:00Z");
    expect(await held()).toBe(1);
    await withOrgContext(db(), orgA, (tx) =>
      tx.execute(
        sql`update core.email_deliveries set sent_at = now() - interval '9 days' where recipient = ${person.email}`,
      ),
    );
    await at("2027-03-03T08:30:00Z");
    expect(await held()).toBe(0);
  });

  describe("the organization's three settings", () => {
    const shown = async () =>
      (await inject("GET", RULES, cookie)).json().summaries as unknown;

    it("start at 08:00, UTC and Monday, and change one at a time", async () => {
      expect(await shown()).toEqual({ hour: 8, timeZone: "UTC", weekday: 1 });
      for (const [change, now] of [
        [{ hour: 0 }, { hour: 0, timeZone: "UTC", weekday: 1 }],
        [
          { timeZone: "asia/riyadh" },
          { hour: 0, timeZone: "Asia/Riyadh", weekday: 1 },
        ],
        [{ weekday: 7 }, { hour: 0, timeZone: "Asia/Riyadh", weekday: 7 }],
        [{}, { hour: 0, timeZone: "Asia/Riyadh", weekday: 7 }],
      ] as const) {
        const response = await inject("PATCH", TIMES, cookie, change);
        expect(response.statusCode).toBe(200);
        expect(response.json()).toEqual(now);
        expect(await shown()).toEqual(now);
      }
    });

    it("are for its owners and admins alone", async () => {
      const member = await join("amal", "member");
      for (const [method, url, body] of [
        ["GET", RULES],
        ["PATCH", TIMES, { hour: 9 }],
      ] as const) {
        const refused = await inject(method, url, member.cookie, body);
        expect(refused.statusCode).toBe(403);
        expect(refused.json().code).toBe("error.permission.denied");
      }
      // The database refuses it too.
      const write = sql`insert into core.notification_summary_times (org_id, hour) values (${orgA}, 9)`;
      await expect(asPerson(member, write)).rejects.toThrow();
      expect(await shown()).toEqual({ hour: 8, timeZone: "UTC", weekday: 1 });

      const admin = await join("basma", "admin");
      const set = await inject("PATCH", TIMES, admin.cookie, { hour: 9 });
      expect(set.statusCode).toBe(200);
      // Another organization keeps its own.
      const { rows } = await withOrgContext(db(), orgB, (tx) =>
        tx.execute(sql`select 1 from core.notification_summary_times`),
      );
      expect(rows).toEqual([]);
    });

    it("are refused when they are not a time", async () => {
      for (const change of [
        { hour: 24 },
        { hour: -1 },
        { hour: 8.5 },
        { weekday: 0 },
        { weekday: 8 },
        { minute: 30 },
      ]) {
        const refused = await inject("PATCH", TIMES, cookie, change);
        expect(refused.statusCode).toBe(400);
      }
      const zone = await inject("PATCH", TIMES, cookie, {
        timeZone: "Mars/Base",
      });
      expect(zone.statusCode).toBe(400);
      expect(zone.json().code).toBe("error.organization.time_zone_invalid");
      expect(await shown()).toEqual({ hour: 8, timeZone: "UTC", weekday: 1 });
    });
  });
});
