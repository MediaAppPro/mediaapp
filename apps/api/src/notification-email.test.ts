// An email for each notification (#202): who gets one, what it says, and that
// a delivery that runs again, fails or is rolled back sends nothing twice and
// nothing wrong. The transport is a fake passed in.
import { randomBytes, randomUUID } from "node:crypto";
import {
  type Cache,
  EMAIL_SEND_JOB,
  type EmailMessage,
  type EmailService,
  type EmailTransport,
  NOTIFICATION_DELIVERY_JOB,
  NOTIFICATION_EMAIL,
  type NotificationDelivery,
  type QueuedJob,
  type RuntimeLogger,
  coreEmailKinds,
  createModuleContext,
  createModuleRuntime,
  createQueueConnection,
  createWorkspace,
  defineModule,
  deliverNotification,
  openSetup,
  queueEmail,
  sendQueuedEmail,
  setModuleEnabled,
  syncMultiTenant,
  updateOrganizationSettings,
  withOrgContext,
} from "@mediaapp/core/host";
import { LOCALES, type NotificationRule } from "@mediaapp/shared";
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
  serviceUrls,
} from "./testing.ts";

const PUBLIC_URL = "https://media.example.com";
const SHARED = "notes.note_shared";
const PLANNED = "notes.note_planned";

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
  const keep =
    (level: string) =>
    (fields: object, message?: string): void => {
      const { err } = fields as { err?: Error };
      lines.push({
        level,
        fields,
        message,
        // As pino writes an error: its message, its stack and its fields.
        ...(err
          ? { err: { ...err, text: err.message, stack: err.stack } }
          : {}),
      });
    };
  const log: RuntimeLogger = {
    debug: keep("debug"),
    info: keep("info"),
    warn: keep("warn"),
    error: keep("error"),
    child: () => log,
  };
  return { log, lines, text: () => JSON.stringify(lines) };
}

async function eventually(check: () => boolean | Promise<boolean>) {
  const deadline = Date.now() + 5_000;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error("condition not reached");
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

/** Without the marks that keep a name's own direction. */
const plain = (text = "") => text.replaceAll(/[\u2068\u2069]/g, "");

type Person = { id: string; email: string };

describe("an email for each notification", () => {
  let database: TestDatabase;
  let cache: Cache;
  let app: FastifyInstance;
  let orgA: string;
  /** Both of an email's links name the organization they are for. */
  const settingsLink = () => `${PUBLIC_URL}/account/notifications?org=${orgA}`;
  let orgB: string;
  let cookie: string;
  /** The owner of the first organization, who causes what is sent. */
  let zainab: Person;
  let ben: Person;
  let workspace: { id: string; number: number };

  const db = () => database.client.db;

  const serviceWith = (send: EmailTransport["send"]): EmailService => ({
    status: "configured",
    transport: { send },
    domain: "example.com",
  });
  const working = serviceWith(async () => ({ messageId: "<x@example.com>" }));
  const services = (email: EmailService | undefined = working) => ({
    db: db(),
    cache,
    encryptionKey: TEST_KEY,
    email,
  });

  const addPerson = async (
    name: string,
    { locale = "en" as string | null, orgs = [orgA] } = {},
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
    }
    return { id, email };
  };

  const setRule = async (
    rule: NotificationRule,
    { type = SHARED, channel = "email", orgId = orgA } = {},
  ) =>
    withOrgContext(db(), orgId, async (tx) => {
      await tx.execute(sql`select set_config('app.whole_org', 'on', true)`);
      await tx.execute(
        sql`insert into core.notification_rules (org_id, type, channel, rule)
            values (${orgId}, ${type}, ${channel}, ${rule})
            on conflict (org_id, type, channel) do update set rule = excluded.rule`,
      );
    });

  const asPerson = (
    { id }: Person,
    query: ReturnType<typeof sql>,
    orgId = orgA,
  ) =>
    withOrgContext(db(), orgId, async (tx) => {
      await tx.execute(sql`select set_config('app.user_id', ${id}, true)`);
      return tx.execute(query);
    });

  const choose = (person: Person, enabled: boolean, channel = "email") =>
    asPerson(
      person,
      sql`insert into core.notification_preferences (org_id, user_id, type, channel, enabled)
          values (${orgA}, ${person.id}, ${SHARED}, ${channel}, ${enabled})`,
    );

  const inInbox = async (person: Person) =>
    (await asPerson(person, sql`select 1 from core.notifications`)).rows.length;

  /** The job `ctx.notify` leaves, to these people. */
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

  const deliver = (
    job: ReturnType<typeof jobTo>,
    email: EmailService | undefined = working,
  ) => deliverNotification(services(email), app.modules, job);

  /** Takes the queued emails out of the outbox. */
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
    log = capturingLog().log,
  ): Promise<{ sent: EmailMessage[]; outcomes: string[] }> => {
    const sent: EmailMessage[] = [];
    const outcomes: string[] = [];
    for (const job of jobs) {
      outcomes.push(
        await sendQueuedEmail(
          {
            db: db(),
            encryptionKey: TEST_KEY,
            email: serviceWith(async (message) => {
              sent.push(message);
              return { messageId: "<x@example.com>" };
            }),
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

  /** Runs the queued emails; gives what was sent. */
  const sendAll = async (orgId = orgA) =>
    (await run(await takeEmails(orgId))).sent;

  /** Who was sent an email, in the order of `people`. */
  const reached = async (people: Person[], orgId = orgA) => {
    const to = (await sendAll(orgId)).map((message) => message.to);
    expect(new Set(to).size).toBe(to.length);
    expect(to.every((one) => people.some(({ email }) => email === one))).toBe(
      true,
    );
    return people.map(({ email }) => to.includes(email));
  };

  const deliveryRows = async (orgId = orgA) =>
    (
      await withOrgContext(db(), orgId, (tx) =>
        tx.execute<{ row: string; id: string; status: string }>(
          sql`select row_to_json(d)::text as row, id, status from core.email_deliveries d
              where type = ${NOTIFICATION_EMAIL}`,
        ),
      )
    ).rows;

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
    workspace = await createWorkspace(db(), orgA, "Sport");
    ben = await addPerson("ben");
  });

  beforeEach(async () => {
    for (const orgId of [orgA, orgB]) await takeEmails(orgId);
    await setRule("on");
    await setRule("on", { channel: "inbox" });
    await setRule("on", { type: PLANNED });
  });

  afterAll(async () => {
    await app.close();
    cache.disconnect();
    await database.drop();
  });

  describe("goes to", () => {
    // Someone without a choice, someone who turned it on, someone off.
    const expected: Record<NotificationRule, boolean[]> = {
      on: [true, true, false],
      optional: [false, true, false],
      required: [true, true, true],
      off: [false, false, false],
    };
    for (const [rule, who] of Object.entries(expected)) {
      it(`whom the organization's value and their own choice say: ${rule}`, async () => {
        const people = [
          await addPerson("plain"),
          await addPerson("on"),
          await addPerson("off"),
        ] as const;
        await choose(people[1], true);
        await choose(people[2], false);
        await setRule(rule as NotificationRule);
        await deliver(jobTo([...people]));
        expect(await reached([...people])).toEqual(who);
        // The inbox goes by its own.
        expect(await Promise.all(people.map(inInbox))).toEqual([1, 1, 1]);
      });
    }

    it("nobody until someone chooses it", async () => {
      await withOrgContext(db(), orgA, async (tx) => {
        await tx.execute(sql`select set_config('app.whole_org', 'on', true)`);
        await tx.execute(
          sql`delete from core.notification_rules where channel = 'email'`,
        );
      });
      const wants = await addPerson("wants");
      await choose(wants, true);
      await deliver(jobTo([ben, wants]));
      expect(await reached([ben, wants])).toEqual([false, true]);
    });

    it("someone whose inbox does not get it", async () => {
      await setRule("off", { channel: "inbox" });
      const person = await addPerson("mail-only");
      await deliver(jobTo([person]));
      expect(await reached([person])).toEqual([true]);
      expect(await inInbox(person)).toBe(0);
    });

    it("members only, and never the person who caused it", async () => {
      const stranger = await addPerson("stranger", { orgs: [orgB] });
      await deliver(jobTo([zainab, ben, stranger]));
      expect(await reached([zainab, ben, stranger])).toEqual([
        false,
        true,
        false,
      ]);
      await deliver(jobTo([zainab, ben], { actorId: ben.id.toUpperCase() }));
      expect(await reached([zainab, ben])).toEqual([true, false]);
    });

    it("only those who can open the workspace it is about", async () => {
      await deliver(
        jobTo([zainab, ben], {
          type: PLANNED,
          workspaceId: workspace.id,
          actorId: null,
        }),
      );
      const [message, ...rest] = await sendAll();
      expect(rest).toEqual([]);
      expect(message?.to).toBe(zainab.email);
      expect(message?.text).toContain(
        `${PUBLIC_URL}/w/${workspace.number}/notes/plan`,
      );
    });

    it("whoever stopped the notifications about it only when it is required", async () => {
      const person = await addPerson("muted");
      await asPerson(
        person,
        sql`insert into core.notification_mutes (org_id, user_id, group_key) values (${orgA}, ${person.id}, 'note-1')`,
      );
      await deliver(jobTo([person, ben], { groupKey: "note-1" }));
      expect(await reached([person, ben])).toEqual([false, true]);
      await setRule("required");
      await deliver(jobTo([person], { groupKey: "note-1" }));
      expect(await reached([person])).toEqual([true]);
    });

    it("whoever chose a summary, as one for each", async () => {
      const person = await addPerson("daily");
      await asPerson(
        person,
        sql`insert into core.notification_email_choices (org_id, user_id, frequency) values (${orgA}, ${person.id}, 'daily')`,
      );
      await deliver(jobTo([person]));
      await deliver(jobTo([person]));
      expect(await sendAll()).toHaveLength(2);
    });

    it("the others when one address cannot be sent to", async () => {
      const broken = await addPerson("broken");
      await db().execute(
        sql`update auth.user set email = 'a b@example.com' where id = ${broken.id}`,
      );
      await deliver(jobTo([broken, ben]));
      expect((await sendAll()).map(({ to }) => to)).toEqual([ben.email]);
      expect(await inInbox(broken)).toBe(1);
    });
  });

  describe("says", () => {
    const note = '<script>alert("x")</script> &amp; <b>louder</b>\nand slower';
    const returned = (to: Person[]) =>
      jobTo(to, {
        moduleId: "core",
        type: "core.workflow_item_returned",
        params: { item: "Lighting <plan>", step: 3, note },
        target: {
          route: "item",
          params: { itemId: "0198f2c4-7b8e-7a51-9b3c-2f4d6e8a0f90" },
        },
      });
    const expected = {
      en: {
        subject:
          "Zainab Mostafavi sent “Lighting <plan>” back to you, at step 3",
        action: "Open in MediaApp",
        settings: "Your notification settings in Northern <Studio>",
        html: '<html lang="en" dir="ltr">',
      },
      ar: {
        subject: "أعاد إليك Zainab Mostafavi «Lighting <plan>»، عند الخطوة 3",
        action: "فتح في MediaApp",
        settings: "إعدادات إشعاراتك في Northern <Studio>",
        html: '<html lang="ar" dir="rtl">',
      },
    };
    const itemLink = () =>
      `${PUBLIC_URL}/items/0198f2c4-7b8e-7a51-9b3c-2f4d6e8a0f90?org=${orgA}`;

    beforeEach(() => setRule("on", { type: "core.workflow_item_returned" }));

    for (const locale of LOCALES) {
      it(`the line, the note and both links, in the person's language: ${locale}`, async () => {
        const person = await addPerson("reader", { locale });
        await deliver(returned([person]));
        const [message] = await sendAll();
        const words = expected[locale];
        expect(plain(message?.subject)).toBe(words.subject);
        expect(plain(message?.text)).toBe(
          [
            words.subject,
            "",
            note,
            "",
            `${words.action}:`,
            itemLink(),
            "",
            `${words.settings}:`,
            settingsLink(),
            "",
          ].join("\n"),
        );
        const html = plain(message?.html);
        expect(html).toContain(words.html);
        expect(html).toContain(`href="${itemLink()}"`);
        expect(html).toContain(`>${words.action}</a>`);
        expect(html).toContain(`href="${settingsLink()}"`);
        // What people wrote is text: none of it is markup.
        expect(html).toContain(
          "&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp;amp; &lt;b&gt;louder&lt;/b&gt;<br>and slower",
        );
        expect(html).toContain("Lighting &lt;plan&gt;");
        expect(html).toContain("Northern &lt;Studio&gt;");
        expect(html).not.toMatch(/<script|<b>|<plan>|<Studio>/);
        expect(message?.headers).toEqual({
          "Auto-Submitted": "auto-generated",
        });
      });
    }

    it("it in the organization's language to someone who chose none", async () => {
      const person = await addPerson("unset", { locale: null });
      await deliver(returned([person]));
      await updateOrganizationSettings(db(), orgA, { defaultLanguage: "ar" });
      try {
        await deliver(returned([person]));
      } finally {
        await updateOrganizationSettings(db(), orgA, { defaultLanguage: "en" });
      }
      expect(
        (await sendAll()).map(({ subject }) => plain(subject)).sort(),
      ).toEqual([expected.en.subject, expected.ar.subject].sort());
    });

    it("no more than the line without a note and a link", async () => {
      await deliver(
        jobTo([ben], {
          moduleId: "core",
          type: "core.workflow_item_returned",
          params: { item: "Two\r\nBcc: x@example.com", step: 1 },
          target: null,
        }),
      );
      const [message] = await sendAll();
      // On one line, which the transport asks for.
      expect(plain(message?.subject)).toBe(
        "Zainab Mostafavi sent “Two Bcc: x@example.com” back to you, at step 1",
      );
      expect(message?.text).not.toContain("Open in MediaApp");
      expect(message?.html).not.toContain("Open in MediaApp");
      expect(message?.html).toContain(settingsLink());
    });
  });

  describe("is sent once", () => {
    it("when the delivery runs again, with an inbox row or without", async () => {
      for (const inbox of ["on", "off"] as const) {
        await setRule(inbox, { channel: "inbox" });
        const job = jobTo([ben]);
        await deliver(job);
        const first = await takeEmails();
        expect(first).toHaveLength(1);
        // Again before the email is sent, and again after.
        await deliver(job);
        expect((await run(first)).sent).toHaveLength(1);
        await deliver(job);
        expect(await takeEmails()).toEqual([]);
        // The same email's job, twice.
        expect((await run(first)).outcomes).toEqual(["skipped"]);
      }
    });

    it("when two runs of the delivery overlap", async () => {
      const job = jobTo([ben, await addPerson("other")]);
      await Promise.all([deliver(job), deliver(job), deliver(job)]);
      expect(await takeEmails()).toHaveLength(2);
    });
  });

  describe("is not sent", () => {
    it("when the delivery or the change rolls back", async () => {
      const before = (await deliveryRows()).length;
      // The emails are written; then the inbox refuses the parameters.
      const job = jobTo([ben], { params: { title: "x".repeat(9_000) } });
      await expect(deliver(job)).rejects.toThrow("notifications_params");

      const ctx = createModuleContext({
        services: services(),
        registry: app.modules,
        moduleId: "notes",
        orgId: orgA,
        log: capturingLog().log,
      });
      await expect(
        ctx.db.tx(async () => {
          await ctx.notify("note_shared", { to: [ben.id] });
          throw new Error("change failed");
        }),
      ).rejects.toThrow("change failed");
      const { rows } = await withOrgContext(db(), orgA, (tx) =>
        tx.execute(
          sql`select 1 from core.outbox where name = ${NOTIFICATION_DELIVERY_JOB}`,
        ),
      );
      expect(rows).toEqual([]);
      expect(await takeEmails()).toEqual([]);
      expect(await deliveryRows()).toHaveLength(before);
    });

    it("while the install has no email set up", async () => {
      const person = await addPerson("offline");
      const before = (await deliveryRows()).length;
      for (const status of ["not_configured", "invalid"] as const) {
        await deliver(jobTo([person]), { status });
      }
      expect(await takeEmails()).toEqual([]);
      expect(await deliveryRows()).toHaveLength(before);
      expect(await inInbox(person)).toBe(2);
    });

    it("to someone who left, lost the workspace or lost the module since", async () => {
      const withdrawn = async (
        job: ReturnType<typeof jobTo>,
        change: () => Promise<unknown>,
      ) => {
        await deliver(job);
        const jobs = await takeEmails();
        expect(jobs).toHaveLength(1);
        await change();
        expect(await run(jobs)).toEqual({ sent: [], outcomes: ["failed"] });
        const rows = await deliveryRows();
        expect(rows.find(({ id }) => id === jobs[0]?.id)?.row).toContain(
          '"error_code":"error.notification.withdrawn"',
        );
      };
      const inOrg = (query: ReturnType<typeof sql>) =>
        withOrgContext(db(), orgA, async (tx) => {
          await tx.execute(sql`select set_config('app.whole_org', 'on', true)`);
          return tx.execute(query);
        });

      const leaver = await addPerson("leaver");
      await withdrawn(jobTo([leaver]), () =>
        inOrg(
          sql`delete from core.membership where org_id = ${orgA} and user_id = ${leaver.id}`,
        ),
      );
      const mover = await addPerson("mover");
      await inOrg(
        sql`insert into core.workspace_members (org_id, workspace_id, user_id, role_id)
            select ${orgA}, ${workspace.id}, ${mover.id}, id from core.workspace_roles where key = 'contributor'`,
      );
      await withdrawn(
        jobTo([mover], { type: PLANNED, workspaceId: workspace.id }),
        () =>
          inOrg(
            sql`delete from core.workspace_members where user_id = ${mover.id}`,
          ),
      );
      const turn = (on: boolean) =>
        setModuleEnabled({ db: db(), cache }, app.modules, orgA, "notes", on);
      try {
        await withdrawn(jobTo([ben]), () => turn(false));
      } finally {
        await turn(true);
      }
    });
  });

  it("stays in its organization", async () => {
    const both = await addPerson("both", { orgs: [orgA, orgB] });
    // Required in the first one; the second leaves it to the person.
    await setRule("required");
    await deliver(jobTo([both, ben], {}, orgB));
    expect(await takeEmails(orgB)).toEqual([]);

    await setRule("on", { orgId: orgB });
    await deliver(jobTo([both, ben], {}, orgB));
    expect(await takeEmails(orgA)).toEqual([]);
    const [job, ...rest] = await takeEmails(orgB);
    expect(rest).toEqual([]);
    if (!job) throw new Error("no email was queued");
    // The first organization cannot send it, nor see that there is one.
    expect((await run([{ ...job, orgId: orgA }])).outcomes).toEqual([
      "skipped",
    ]);
    expect((await deliveryRows(orgA)).map(({ id }) => id)).not.toContain(
      job.id,
    );
    const { sent } = await run([job]);
    expect(sent.map(({ to }) => to)).toEqual([both.email]);
    expect(sent[0]?.text).toContain("Southern Studio");
    // Someone of the first organization is not named in the second.
    expect(sent[0]?.text).not.toContain("Zainab");
  });

  describe("keeps to itself", () => {
    const title = "A very secret plan";

    it("the address and what it says: not in the job, the record or the log", async () => {
      await deliver(jobTo([ben], { params: { title } }));
      const jobs = await takeEmails();
      const captured = capturingLog();
      expect((await run(jobs, captured.log)).outcomes).toEqual(["sent"]);
      expect(captured.lines).toHaveLength(1);
      const stored = JSON.stringify(jobs);
      const record = (await deliveryRows()).find(
        ({ id }) => id === jobs[0]?.id,
      )?.row;
      for (const text of [stored, record, captured.text()]) {
        expect(text).toContain(NOTIFICATION_EMAIL);
        expect(text).not.toContain(title);
        expect(text).not.toContain(PUBLIC_URL);
      }
      for (const text of [stored, captured.text()]) {
        expect(text).not.toContain(ben.email);
      }
    });

    it("both, when the delivery fails", async () => {
      const params = { title: title + "x".repeat(9_000) };
      const error = await deliver(jobTo([ben], { params })).then(
        () => undefined,
        (reason: unknown) => reason as Error,
      );
      expect(error?.message).toContain("23514");
      const captured = capturingLog();
      captured.log.error({ err: error }, "job failed");
      expect(captured.text()).toContain("notifications_params");
      expect(captured.text()).not.toContain(title);
      expect(captured.text()).not.toContain(ben.email);
    });
  });

  it("goes through a queue of its own, which holds up no other job", async () => {
    // Only what this test queues goes through the queue.
    for (const orgId of [orgA, orgB]) {
      await withOrgContext(db(), orgId, (tx) =>
        tx.execute(sql`delete from core.outbox`),
      );
    }
    const connection = createQueueConnection(serviceUrls().cacheUrl);
    const prefix = `test-${randomBytes(6).toString("hex")}`;
    const sent: string[] = [];
    const captured = capturingLog();
    // The mail server hangs on the notification's email until it is let go.
    let letGo = () => {};
    const hanging = new Promise<void>((resolve) => {
      letGo = resolve;
    });
    let hangs = false;
    const email = serviceWith(async ({ to }) => {
      if (to === ben.email) {
        hangs = true;
        await hanging;
      }
      sent.push(to);
      return { messageId: "<x@example.com>" };
    });
    const runtime = createModuleRuntime({
      services: services(),
      registry: app.modules,
      connection,
      log: captured.log,
      prefix,
      pollMs: 20,
      concurrency: 1,
      email: {
        service: email,
        kinds: {
          ...coreEmailKinds({
            db: db(),
            publicUrl: PUBLIC_URL,
            registry: app.modules,
          }),
          other: { render: () => ({ subject: "Other", text: "Other" }) },
        },
      },
    });
    try {
      await deliver(jobTo([ben]));
      await withOrgContext(db(), orgA, (tx) =>
        queueEmail(tx, TEST_KEY, {
          orgId: orgA,
          type: "other",
          to: "other@example.com",
          locale: "en",
        }),
      );
      const ctx = createModuleContext({
        services: services(),
        registry: app.modules,
        moduleId: "notes",
        orgId: orgA,
        log: captured.log,
      });
      await ctx.db.tx(() =>
        ctx.notify("note_shared", {
          to: [zainab.id],
          params: { title: "Lighting plan" },
        }),
      );
      const before = await inInbox(zainab);
      runtime.start();
      await eventually(() => hangs && sent.length === 1);
      await eventually(async () => (await inInbox(zainab)) === before + 1);
      expect(sent).toEqual(["other@example.com"]);
      letGo();
      await eventually(() => sent.length === 3);
      expect(sent).toEqual(["other@example.com", ben.email, zainab.email]);
    } finally {
      letGo();
      await runtime.close();
      connection.disconnect();
    }
    expect(captured.text()).not.toContain(ben.email);
  });

  it("tells both settings pages whether email is set up", async () => {
    const without = buildTestApp(
      database.client,
      cache,
      { multiTenant: true, email: { status: "invalid" } },
      {},
      [notes],
    );
    try {
      for (const [install, emailConfigured] of [
        [app, true],
        [without, false],
      ] as const) {
        for (const url of [
          "/api/notifications/types",
          "/api/organizations/current/notification-rules",
        ]) {
          const response = await install.inject({
            method: "GET",
            url,
            headers: { cookie },
          });
          expect(response.statusCode).toBe(200);
          expect(response.json()).toMatchObject({ emailConfigured });
        }
      }
    } finally {
      await without.close();
    }
  });
});
