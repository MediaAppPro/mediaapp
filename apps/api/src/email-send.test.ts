// The sending job (#104): `core.email-send` through the outbox, the sealed
// secret, the delivery records and their retries. The transport is a fake
// passed in.
import { randomBytes, randomUUID } from "node:crypto";
import {
  type Cache,
  type EmailKinds,
  type EmailService,
  type EmailTransport,
  type ModuleRuntime,
  type RuntimeLogger,
  EMAIL_ATTEMPTS,
  EMAIL_FIRST_RETRY_MS,
  EMAIL_SEND_JOB,
  EmailDeliveryBusy,
  EmailError,
  createModuleRegistry,
  createModuleRuntime,
  createQueueConnection,
  failQueuedEmail,
  queueEmail,
  sendQueuedEmail,
  syncMultiTenant,
  withOrgContext,
} from "@mediaapp/core/host";
import { sql } from "drizzle-orm";
import {
  TEST_KEY,
  type TestDatabase,
  createTestCache,
  createTestDatabase,
  serviceUrls,
} from "./testing.ts";

const RECIPIENT = "ana@example.com";

/** A token and the link that carries it, which must never be stored. */
const newToken = () => randomBytes(24).toString("base64url");
const linkOf = (token: string) =>
  `https://app.example.com/invite#token=${token}`;

/** One kind of email that puts its secret in a link, as an invitation will. */
const kinds: EmailKinds = {
  invitation: {
    render: ({ locale, secret }) => ({
      subject: locale === "ar" ? "دعوة" : "Invitation",
      text: `Join here: ${linkOf(secret ?? "")}`,
    }),
  },
};

function fakeTransport(send?: EmailTransport["send"]) {
  return {
    send: vi.fn<EmailTransport["send"]>(
      send ?? (async () => ({ messageId: "<sent@example.com>" })),
    ),
  };
}

const serviceWith = (transport: EmailTransport): EmailService => ({
  status: "configured",
  transport,
  domain: "example.com",
});

/** A logger that keeps every line, to look for what must never be logged. */
function capturingLog() {
  const lines: unknown[] = [];
  const keep =
    (level: string) =>
    (fields: object, message?: string): void => {
      lines.push({ level, fields, message });
    };
  const log: RuntimeLogger = {
    debug: keep("debug"),
    info: keep("info"),
    warn: keep("warn"),
    error: keep("error"),
    child: () => log,
  };
  return { log, text: () => JSON.stringify(lines) };
}

/** Waits until `check` holds, or fails after a few seconds. */
async function eventually(check: () => boolean | Promise<boolean>) {
  const deadline = Date.now() + 5_000;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error("condition not reached");
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

type DeliveryRow = {
  status: string;
  attempts: number;
  error_code: string | null;
  reply_code: number | null;
  sent_at: string | null;
  failed_at: string | null;
};

describe("sending email", () => {
  let database: TestDatabase;
  let orgA: string;
  let orgB: string;

  const db = () => database.client.db;

  const createOrganization = async (slug: string) => {
    const orgId = randomUUID();
    await withOrgContext(db(), orgId, (tx) =>
      tx.execute(
        sql`insert into core.organization (org_id, slug, name) values (${orgId}, ${slug}, ${slug})`,
      ),
    );
    return orgId;
  };

  /** Queues an email the way a change would, and returns its job. */
  const queue = async (orgId: string, secret?: string) => {
    const deliveryId = await withOrgContext(db(), orgId, (tx) =>
      queueEmail(tx, TEST_KEY, {
        orgId,
        type: "invitation",
        to: RECIPIENT,
        locale: "en",
        ref: randomUUID(),
        ...(secret !== undefined ? { secret } : {}),
      }),
    );
    const { rows } = await withOrgContext(db(), orgId, (tx) =>
      tx.execute<{ body: { data: unknown } }>(
        sql`select body from core.outbox where body->'data'->>'deliveryId' = ${deliveryId}`,
      ),
    );
    const body = rows[0]?.body;
    if (!body) throw new Error("no job in the outbox");
    return { deliveryId, job: { orgId, data: body.data }, body };
  };

  const deliveryOf = async (orgId: string, deliveryId: string) => {
    const { rows } = await withOrgContext(db(), orgId, (tx) =>
      tx.execute<DeliveryRow>(
        sql`select status, attempts, error_code, reply_code, sent_at, failed_at
              from core.email_deliveries where id = ${deliveryId}`,
      ),
    );
    return rows[0];
  };

  const servicesFor = (
    transport: EmailTransport | undefined,
    log = capturingLog().log,
  ) => ({
    db: db(),
    encryptionKey: TEST_KEY,
    email: transport
      ? serviceWith(transport)
      : { status: "not_configured" as const },
    kinds,
    log,
  });

  beforeAll(async () => {
    database = await createTestDatabase();
    await syncMultiTenant(db(), true);
    orgA = await createOrganization("alpha");
    orgB = await createOrganization("beta");
  });

  afterAll(async () => {
    await database.drop();
  });

  describe("queueing", () => {
    it("writes a queued delivery and its job in the caller's transaction", async () => {
      const token = newToken();
      const { deliveryId, body } = await queue(orgA, token);
      expect(await deliveryOf(orgA, deliveryId)).toMatchObject({
        status: "queued",
        attempts: 0,
        error_code: null,
      });
      expect(body).toMatchObject({
        id: deliveryId,
        orgId: orgA,
        name: EMAIL_SEND_JOB,
        data: { deliveryId, type: "invitation", locale: "en" },
      });
      // The secret travels sealed; the recipient is read from the row.
      const text = JSON.stringify(body);
      expect(text).not.toContain(token);
      expect(text).not.toContain(RECIPIENT);
      expect((body.data as { sealed?: string }).sealed).toMatch(/^v1\./);
    });

    it("rolls the delivery and the job back with the transaction", async () => {
      let deliveryId = "";
      await expect(
        withOrgContext(db(), orgA, async (tx) => {
          deliveryId = await queueEmail(tx, TEST_KEY, {
            orgId: orgA,
            type: "invitation",
            to: RECIPIENT,
            locale: "en",
          });
          throw new Error("change failed");
        }),
      ).rejects.toThrow("change failed");
      expect(await deliveryOf(orgA, deliveryId)).toBeUndefined();
    });

    it("refuses anything but one plain address", async () => {
      for (const to of [
        "a@example.com, b@example.com",
        "Ana <ana@example.com>",
        "ana@example.com\r\nBcc: b@example.com",
      ]) {
        await expect(
          withOrgContext(db(), orgA, (tx) =>
            queueEmail(tx, TEST_KEY, {
              orgId: orgA,
              type: "invitation",
              to,
              locale: "en",
            }),
          ),
        ).rejects.toThrow("one plain address");
      }
    });
  });

  describe("the job", () => {
    it("sends the rendered email and records it as sent", async () => {
      const token = newToken();
      const { deliveryId, job } = await queue(orgA, token);
      const transport = fakeTransport();
      expect(await sendQueuedEmail(servicesFor(transport), job)).toBe("sent");
      expect(transport.send).toHaveBeenCalledTimes(1);
      expect(transport.send.mock.calls[0]?.[0]).toEqual({
        to: RECIPIENT,
        subject: "Invitation",
        text: `Join here: ${linkOf(token)}`,
        messageId: `<${deliveryId}@example.com>`,
        headers: { "Auto-Submitted": "auto-generated" },
      });
      const row = await deliveryOf(orgA, deliveryId);
      expect(row).toMatchObject({ status: "sent", attempts: 1 });
      expect(row?.sent_at).not.toBeNull();
    });

    it("never stores or logs the token or the link", async () => {
      const token = newToken();
      const { deliveryId, job, body } = await queue(orgA, token);
      const { log, text: logged } = capturingLog();
      const transport = fakeTransport();
      await sendQueuedEmail(servicesFor(transport, log), job);
      // The email carried them, so their absence below means something.
      expect(transport.send.mock.calls[0]?.[0].text).toContain(linkOf(token));

      const { rows } = await withOrgContext(db(), orgA, (tx) =>
        tx.execute<{ row: unknown }>(
          sql`select row_to_json(d) as row from core.email_deliveries d where id = ${deliveryId}`,
        ),
      );
      const stored = JSON.stringify(rows[0]?.row);
      expect(stored).toContain(deliveryId);
      for (const text of [stored, JSON.stringify(body), logged()]) {
        expect(text).not.toContain(token);
        expect(text).not.toContain("invite#");
        expect(text).not.toContain("Join here");
        expect(text).not.toContain("Invitation");
      }
      expect(logged()).toContain(deliveryId);
      expect(logged()).not.toContain(RECIPIENT);
    });

    it("tries a temporary failure again and then sends", async () => {
      const { deliveryId, job } = await queue(orgA, newToken());
      const transport = fakeTransport();
      transport.send.mockRejectedValueOnce(
        new EmailError("connect", true, { reason: "ECONNECTION" }),
      );
      // Thrown, so the queue runs it again after its backoff.
      await expect(
        sendQueuedEmail(servicesFor(transport), job),
      ).rejects.toBeInstanceOf(EmailError);
      expect(await deliveryOf(orgA, deliveryId)).toMatchObject({
        status: "queued",
        attempts: 1,
        error_code: "error.email.connect",
      });

      expect(await sendQueuedEmail(servicesFor(transport), job)).toBe("sent");
      expect(transport.send).toHaveBeenCalledTimes(2);
      expect(await deliveryOf(orgA, deliveryId)).toMatchObject({
        status: "sent",
        attempts: 2,
        error_code: null,
      });
    });

    it("does not try a permanent failure again", async () => {
      const { deliveryId, job } = await queue(orgA, newToken());
      const transport = fakeTransport(async () => {
        throw new EmailError("recipient", false, { replyCode: 550 });
      });
      // Not thrown, so the queue does not run it again.
      expect(await sendQueuedEmail(servicesFor(transport), job)).toBe("failed");
      const row = await deliveryOf(orgA, deliveryId);
      expect(row).toMatchObject({
        status: "failed",
        attempts: 1,
        error_code: "error.email.recipient",
        reply_code: 550,
      });
      expect(row?.failed_at).not.toBeNull();

      expect(await sendQueuedEmail(servicesFor(transport), job)).toBe(
        "skipped",
      );
      expect(transport.send).toHaveBeenCalledTimes(1);
    });

    it("gives up on a temporary failure at the last attempt", async () => {
      const { deliveryId, job } = await queue(orgA, newToken());
      await withOrgContext(db(), orgA, (tx) =>
        tx.execute(
          sql`update core.email_deliveries set attempts = ${EMAIL_ATTEMPTS - 1} where id = ${deliveryId}`,
        ),
      );
      const transport = fakeTransport(async () => {
        throw new EmailError("connect", true, { replyCode: 421 });
      });
      expect(await sendQueuedEmail(servicesFor(transport), job)).toBe("failed");
      expect(await deliveryOf(orgA, deliveryId)).toMatchObject({
        status: "failed",
        attempts: EMAIL_ATTEMPTS,
        error_code: "error.email.connect",
        reply_code: 421,
      });
    });

    it("gives up at the queue's last attempt, whatever the row counted", async () => {
      const { deliveryId, job } = await queue(orgA, newToken());
      const transport = fakeTransport(async () => {
        throw new EmailError("connect", true);
      });
      expect(
        await sendQueuedEmail(servicesFor(transport), job, {
          lastAttempt: true,
        }),
      ).toBe("failed");
      expect(await deliveryOf(orgA, deliveryId)).toMatchObject({
        status: "failed",
        attempts: 1,
        error_code: "error.email.connect",
      });
    });

    it("tries an unexpected error again without passing on its message", async () => {
      const token = newToken();
      const { deliveryId, job } = await queue(orgA, token);
      const { log, text: logged } = capturingLog();
      const services = {
        ...servicesFor(fakeTransport(), log),
        kinds: {
          invitation: {
            render: ({ secret }: { secret?: string }) => {
              throw new Error(`cannot render ${linkOf(secret ?? "")}`);
            },
          },
        },
      };
      const thrown = await sendQueuedEmail(services, job).then(
        () => undefined,
        (error: unknown) => error,
      );
      expect(thrown).toBeInstanceOf(Error);
      expect(String((thrown as Error).message)).not.toContain(token);
      expect(String((thrown as Error).stack)).not.toContain(token);
      expect(logged()).not.toContain(token);
      expect(await deliveryOf(orgA, deliveryId)).toMatchObject({
        status: "queued",
        attempts: 1,
        error_code: "error.email.unexpected",
      });
    });

    it("sends once when the job runs twice", async () => {
      const { job } = await queue(orgA, newToken());
      const transport = fakeTransport();
      expect(await sendQueuedEmail(servicesFor(transport), job)).toBe("sent");
      expect(await sendQueuedEmail(servicesFor(transport), job)).toBe(
        "skipped",
      );
      expect(transport.send).toHaveBeenCalledTimes(1);
    });

    it("sends once when two runs of the job overlap", async () => {
      const { deliveryId, job } = await queue(orgA, newToken());
      let release: () => void = () => undefined;
      let started: () => void = () => undefined;
      const sending = new Promise<void>((resolve) => {
        started = resolve;
      });
      const transport = fakeTransport(async () => {
        started();
        await new Promise<void>((resolve) => {
          release = resolve;
        });
        return { messageId: "<sent@example.com>" };
      });
      const first = sendQueuedEmail(servicesFor(transport), job);
      await sending;
      // The second run finds the first one sending and leaves it to the queue.
      await expect(
        sendQueuedEmail(servicesFor(transport), job),
      ).rejects.toBeInstanceOf(EmailDeliveryBusy);
      release();
      expect(await first).toBe("sent");
      expect(await sendQueuedEmail(servicesFor(transport), job)).toBe(
        "skipped",
      );
      expect(transport.send).toHaveBeenCalledTimes(1);
      expect(await deliveryOf(orgA, deliveryId)).toMatchObject({
        status: "sent",
        attempts: 1,
      });
    });

    it("fails at once while email is not configured", async () => {
      const { deliveryId, job } = await queue(orgA, newToken());
      expect(await sendQueuedEmail(servicesFor(undefined), job)).toBe("failed");
      expect(await deliveryOf(orgA, deliveryId)).toMatchObject({
        status: "failed",
        error_code: "error.email.not_configured",
      });
    });

    it("fails at once when the secret no longer opens", async () => {
      const { deliveryId, job } = await queue(orgA, newToken());
      const transport = fakeTransport();
      const services = {
        ...servicesFor(transport),
        encryptionKey: randomBytes(32),
      };
      expect(await sendQueuedEmail(services, job)).toBe("failed");
      expect(transport.send).not.toHaveBeenCalled();
      expect(await deliveryOf(orgA, deliveryId)).toMatchObject({
        status: "failed",
        error_code: "error.email.secret_unreadable",
      });
    });

    it("opens a secret only for the delivery it was sealed for", async () => {
      const first = await queue(orgA, newToken());
      const second = await queue(orgA, newToken());
      const moved = {
        ...second.job,
        data: {
          ...(second.job.data as object),
          sealed: (first.job.data as { sealed: string }).sealed,
        },
      };
      const transport = fakeTransport();
      expect(await sendQueuedEmail(servicesFor(transport), moved)).toBe(
        "failed",
      );
      expect(transport.send).not.toHaveBeenCalled();
    });
  });

  describe("delivery records", () => {
    it("are invisible to another organization and to no organization", async () => {
      const { deliveryId } = await queue(orgA, newToken());
      const count = async (orgId: string | undefined) => {
        type Tx = Parameters<Parameters<typeof withOrgContext>[2]>[0];
        const read = async (tx: Tx) => {
          const { rows } = await tx.execute<{ n: number }>(
            sql`select count(*)::int as n from core.email_deliveries where id = ${deliveryId}`,
          );
          return rows[0]?.n;
        };
        return orgId
          ? withOrgContext(db(), orgId, read)
          : db().transaction(read);
      };
      expect(await count(orgA)).toBe(1);
      expect(await count(orgB)).toBe(0);
      expect(await count(undefined)).toBe(0);

      // Nor can another organization change it or write one for it.
      const { rowCount } = await withOrgContext(db(), orgB, (tx) =>
        tx.execute(
          sql`update core.email_deliveries set status = 'sent' where id = ${deliveryId}`,
        ),
      );
      expect(rowCount).toBe(0);
      await expect(
        withOrgContext(db(), orgB, (tx) =>
          tx.execute(
            sql`insert into core.email_deliveries (id, org_id, type, recipient) values (${randomUUID()}, ${orgA}, 'invitation', ${RECIPIENT})`,
          ),
        ),
      ).rejects.toThrow();
    });

    it("are kept: not even their organization can delete one", async () => {
      const { deliveryId } = await queue(orgA, newToken());
      const { rowCount } = await withOrgContext(db(), orgA, (tx) =>
        tx.execute(
          sql`delete from core.email_deliveries where id = ${deliveryId}`,
        ),
      );
      expect(rowCount).toBe(0);
      expect(await deliveryOf(orgA, deliveryId)).toBeDefined();
    });
  });

  describe("through the queue", () => {
    let runtime: ModuleRuntime;
    let cache: Cache;
    let connection: ReturnType<typeof createQueueConnection>;
    let prefix: string;
    const transport = fakeTransport();

    beforeAll(async () => {
      // Only the jobs these tests queue go through the queue.
      for (const orgId of [orgA, orgB]) {
        await withOrgContext(db(), orgId, (tx) =>
          tx.execute(sql`delete from core.outbox`),
        );
      }
      cache = await createTestCache();
      connection = createQueueConnection(serviceUrls().cacheUrl);
      prefix = `test-${randomBytes(6).toString("hex")}`;
      runtime = createModuleRuntime({
        services: { db: db(), cache, encryptionKey: TEST_KEY },
        registry: createModuleRegistry([]),
        connection,
        log: capturingLog().log,
        prefix,
        pollMs: 20,
        email: { service: serviceWith(transport), kinds },
      });
      runtime.start();
    });

    afterAll(async () => {
      await runtime.close();
      connection.disconnect();
      cache.disconnect();
    });

    /** The queue's record of the job that sends a delivery, if any. */
    const queuedJob = async (deliveryId: string, state: string) => {
      const ids = await connection.zrange(`${prefix}:jobs:${state}`, 0, -1);
      for (const id of ids) {
        const job = await connection.hgetall(`${prefix}:jobs:${id}`);
        const data = JSON.parse(job["data"] ?? "{}") as {
          data?: { deliveryId?: string };
        };
        if (data.data?.deliveryId === deliveryId) return job;
      }
      return undefined;
    };

    it("schedules a temporary failure again with the email backoff", async () => {
      transport.send.mockReset();
      transport.send.mockRejectedValue(new EmailError("connect", true));
      const { deliveryId } = await queue(orgA, newToken());
      await eventually(
        async () => (await queuedJob(deliveryId, "delayed")) !== undefined,
      );
      const job = await queuedJob(deliveryId, "delayed");
      expect(job?.["atm"] ?? job?.["attemptsMade"]).toBe("1");
      expect(JSON.parse(job?.["opts"] ?? "{}")).toMatchObject({
        attempts: EMAIL_ATTEMPTS,
        backoff: { type: "exponential", delay: EMAIL_FIRST_RETRY_MS },
      });
      expect(await deliveryOf(orgA, deliveryId)).toMatchObject({
        status: "queued",
        attempts: 1,
        error_code: "error.email.connect",
      });
    });

    it("completes a permanent failure without another attempt", async () => {
      transport.send.mockReset();
      transport.send.mockRejectedValue(
        new EmailError("recipient", false, { replyCode: 550 }),
      );
      const { deliveryId } = await queue(orgA, newToken());
      await eventually(
        async () => (await queuedJob(deliveryId, "completed")) !== undefined,
      );
      expect(await queuedJob(deliveryId, "delayed")).toBeUndefined();
      expect(transport.send).toHaveBeenCalledTimes(1);
      expect(await deliveryOf(orgA, deliveryId)).toMatchObject({
        status: "failed",
        error_code: "error.email.recipient",
      });
    });
  });

  describe("a job the queue gives up on", () => {
    let cache: Cache;
    let connection: ReturnType<typeof createQueueConnection>;
    let prefix: string;
    let transport: ReturnType<typeof fakeTransport>;
    /** While true, no transaction can be opened. */
    let databaseDown = false;
    let running: ModuleRuntime[] = [];

    const newRuntime = () => {
      const reachable = db();
      const runtime = createModuleRuntime({
        services: {
          db: new Proxy(reachable, {
            get: (target, name) =>
              name === "transaction"
                ? (...args: Parameters<typeof reachable.transaction>) =>
                    databaseDown
                      ? Promise.reject(new Error("connect ECONNREFUSED"))
                      : reachable.transaction(...args)
                : (Reflect.get(target, name) as unknown),
          }),
          cache,
          encryptionKey: TEST_KEY,
        },
        registry: createModuleRegistry([]),
        connection,
        log: capturingLog().log,
        prefix,
        pollMs: 20,
        email: { service: serviceWith(transport), kinds },
      });
      running.push(runtime);
      return runtime;
    };

    /** Queues an email and hands it to BullMQ, with no worker running yet. */
    const handOver = async (runtime: ModuleRuntime) => {
      const { deliveryId } = await queue(orgA, newToken());
      const { rows } = await withOrgContext(db(), orgA, (tx) =>
        tx.execute<{ id: string }>(
          sql`select id from core.outbox where body->'data'->>'deliveryId' = ${deliveryId}`,
        ),
      );
      await runtime.flush();
      // The job's id in BullMQ is the outbox row's.
      const jobId = rows[0]?.id ?? "";
      return { deliveryId, jobId, key: `${prefix}:jobs:${jobId}` };
    };

    const hasFailedInQueue = async (jobId: string) =>
      (await connection.zscore(`${prefix}:jobs:failed`, jobId)) !== null;

    const isFailed = async (deliveryId: string) =>
      (await deliveryOf(orgA, deliveryId))?.status === "failed";

    beforeAll(async () => {
      cache = await createTestCache();
      connection = createQueueConnection(serviceUrls().cacheUrl);
    });

    beforeEach(async () => {
      await withOrgContext(db(), orgA, (tx) =>
        tx.execute(sql`delete from core.outbox`),
      );
      prefix = `test-${randomBytes(6).toString("hex")}`;
      transport = fakeTransport();
      databaseDown = false;
      running = [];
    });

    afterEach(async () => {
      for (const runtime of running) await runtime.close();
    });

    afterAll(() => {
      connection.disconnect();
      cache.disconnect();
    });

    it("marks the delivery failed when the job fails without running", async () => {
      const runtime = newRuntime();
      const { deliveryId, key } = await handOver(runtime);
      // What BullMQ writes on a job that stalled more than it allows.
      await connection.hset(
        key,
        "defa",
        "job stalled more than allowable limit",
      );
      runtime.start();
      await eventually(() => isFailed(deliveryId));
      expect(transport.send).not.toHaveBeenCalled();
      const row = await deliveryOf(orgA, deliveryId);
      expect(row).toMatchObject({
        attempts: 0,
        error_code: "error.email.unexpected",
      });
      expect(row?.failed_at).not.toBeNull();
    });

    it("marks it failed once the database is back after the last attempt", async () => {
      const runtime = newRuntime();
      const { deliveryId, jobId, key } = await handOver(runtime);
      await connection.hset(key, "atm", EMAIL_ATTEMPTS - 1);
      databaseDown = true;
      runtime.start();
      await eventually(() => hasFailedInQueue(jobId));
      expect(await isFailed(deliveryId)).toBe(false);
      databaseDown = false;
      await eventually(() => isFailed(deliveryId));
      expect(transport.send).not.toHaveBeenCalled();
    });

    it("marks it failed after a restart", async () => {
      const first = newRuntime();
      const { deliveryId, jobId, key } = await handOver(first);
      await connection.hset(key, "atm", EMAIL_ATTEMPTS - 1);
      databaseDown = true;
      first.start();
      await eventually(() => hasFailedInQueue(jobId));
      await first.close();
      databaseDown = false;
      expect(await isFailed(deliveryId)).toBe(false);
      newRuntime().start();
      await eventually(() => isFailed(deliveryId));
    });

    it("leaves a delivery alone while an attempt is left", async () => {
      const runtime = newRuntime();
      const { deliveryId } = await handOver(runtime);
      transport.send.mockRejectedValue(new EmailError("connect", true));
      runtime.start();
      await eventually(
        async () => (await deliveryOf(orgA, deliveryId))?.attempts === 1,
      );
      await runtime.flush();
      expect(await isFailed(deliveryId)).toBe(false);
    });

    it("never turns a sent delivery into a failed one, and keeps the last reason", async () => {
      const services = servicesFor(fakeTransport());
      const sent = await queue(orgA, newToken());
      await sendQueuedEmail(services, sent.job);
      await failQueuedEmail(services, sent.job);
      expect(await deliveryOf(orgA, sent.deliveryId)).toMatchObject({
        status: "sent",
        failed_at: null,
      });

      const refused = await queue(orgA, newToken());
      const failing = servicesFor(
        fakeTransport(async () => {
          throw new EmailError("connect", true, { replyCode: 421 });
        }),
      );
      await sendQueuedEmail(failing, refused.job).catch(() => undefined);
      await failQueuedEmail(services, refused.job);
      expect(await deliveryOf(orgA, refused.deliveryId)).toMatchObject({
        status: "failed",
        error_code: "error.email.connect",
        reply_code: 421,
      });
    });
  });
});
