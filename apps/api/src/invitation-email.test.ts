// The invitation email (#104): queued with the invitation, rendered and sent
// by the `core.email-send` job. The transport is a fake passed in.
import { randomUUID } from "node:crypto";
import {
  type EmailService,
  type EmailTransport,
  type RuntimeLogger,
  type SmtpClient,
  INVITATION_EMAIL,
  coreEmailKinds,
  createInvitation,
  createSmtpTransport,
  readEmailConfig,
  sendQueuedEmail,
  syncMultiTenant,
  updateOrganizationSettings,
  withOrgContext,
} from "@mediaapp/core/host";
import { sql } from "drizzle-orm";
import { TEST_KEY, type TestDatabase, createTestDatabase } from "./testing.ts";

const PUBLIC_URL = "https://media.example.com";

function fakeTransport() {
  return {
    send: vi.fn<EmailTransport["send"]>(async () => ({
      messageId: "<sent@example.com>",
    })),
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

const tokenOf = (link: string) =>
  new URLSearchParams(link.slice(link.indexOf("#") + 1)).get("token") ?? "";

describe("the invitation email", () => {
  let database: TestDatabase;
  let orgId: string;
  let inviter: string;

  const db = () => database.client.db;

  const addUser = async (email: string, locale: string | null) => {
    const id = randomUUID();
    await db().execute(
      sql`insert into auth.user (id, name, email, email_verified, locale)
          values (${id}, ${email}, ${email}, true, ${locale})`,
    );
    return id;
  };

  /** Invites `email`, with email set up unless told otherwise. */
  const invite = (email: string, emailing = true) =>
    createInvitation(
      db(),
      { orgId, email, role: "member", invitedBy: inviter },
      emailing ? { encryptionKey: TEST_KEY } : undefined,
    );

  /** Lets the time pass in which an address gets no second email. */
  const passInterval = (email: string) =>
    withOrgContext(db(), orgId, (tx) =>
      tx.execute(
        sql`update core.email_deliveries
               set created_at = created_at - interval '1 hour'
             where recipient = ${email}`,
      ),
    );

  /** The queued job of an invitation, as the outbox holds it. */
  const jobOf = async (invitationId: string) => {
    const { rows } = await withOrgContext(db(), orgId, (tx) =>
      tx.execute<{ body: { data: Record<string, unknown> } }>(
        sql`select body from core.outbox where body->'data'->>'ref' = ${invitationId}`,
      ),
    );
    return rows;
  };

  const onlyJobOf = async (invitationId: string) => {
    const [row] = await jobOf(invitationId);
    if (!row) throw new Error("no job in the outbox");
    return { body: row.body, job: { orgId, data: row.body.data } };
  };

  /** The delivery record, whole, as text. */
  const deliveryText = async (deliveryId: unknown) => {
    const { rows } = await withOrgContext(db(), orgId, (tx) =>
      tx.execute<{ row: string }>(
        sql`select row_to_json(d)::text as row from core.email_deliveries d where id = ${String(deliveryId)}`,
      ),
    );
    return rows[0]?.row ?? "";
  };

  const delivery = async (deliveryId: unknown) =>
    JSON.parse(await deliveryText(deliveryId)) as {
      type: string;
      recipient: string;
      status: string;
      error_code: string | null;
    };

  const run = (
    job: { orgId: string; data: unknown },
    transport: EmailTransport,
    log = capturingLog().log,
  ) =>
    sendQueuedEmail(
      {
        db: db(),
        encryptionKey: TEST_KEY,
        email: serviceWith(transport),
        kinds: coreEmailKinds({ db: db(), publicUrl: PUBLIC_URL }),
        log,
      },
      job,
    );

  beforeAll(async () => {
    database = await createTestDatabase();
    await syncMultiTenant(db(), true);
    orgId = randomUUID();
    await withOrgContext(db(), orgId, (tx) =>
      tx.execute(
        sql`insert into core.organization (org_id, slug, name) values (${orgId}, 'alpha', 'Alpha & <Co>')`,
      ),
    );
    inviter = await addUser("inviter@example.com", "en");
  });

  afterAll(async () => {
    await database.drop();
  });

  it("never puts the token or the link in the job, the record or the log", async () => {
    const recipient = "new@example.com";
    const { id, link, emailed } = await invite(recipient);
    expect(emailed).toBe(true);
    // The copy-link path stays: the inviter still gets the link.
    expect(link).toMatch(/^\/invite#org=.+&token=.+$/);
    const token = tokenOf(link);
    const fullLink = `${PUBLIC_URL}${link}`;

    const { body, job } = await onlyJobOf(id);
    expect(body.data).toMatchObject({ type: INVITATION_EMAIL, locale: "en" });
    const deliveryId = body.data["deliveryId"];
    expect(await delivery(deliveryId)).toMatchObject({
      type: INVITATION_EMAIL,
      recipient,
      status: "queued",
    });
    for (const stored of [
      JSON.stringify(body),
      await deliveryText(deliveryId),
    ]) {
      expect(stored).not.toContain(token);
      expect(stored).not.toContain("invite#");
    }

    const transport = fakeTransport();
    const captured = capturingLog();
    expect(await run(job, transport, captured.log)).toBe("sent");
    expect(transport.send).toHaveBeenCalledTimes(1);
    const message = transport.send.mock.calls[0]?.[0];
    expect(message?.to).toBe(recipient);
    expect(message?.subject).toBe(
      "Invitation to join Alpha & <Co> on MediaApp",
    );
    expect(message?.text).toContain(fullLink);
    expect(message?.text).toContain("Alpha & <Co>");
    expect(message?.html).toContain(fullLink.replace("&", "&amp;"));
    expect(message?.html).toContain("Alpha &amp; &lt;Co&gt;");
    expect(message?.headers).toEqual({ "Auto-Submitted": "auto-generated" });

    const after = await deliveryText(deliveryId);
    expect(JSON.parse(after)).toMatchObject({ status: "sent" });
    expect(after).not.toContain(token);
    expect(after).not.toContain("invite#");
    expect(captured.text()).not.toContain(token);
    expect(captured.text()).not.toContain("invite#");
    expect(captured.text()).not.toContain(recipient);
  });

  it("still invites, with the link, when email is not set up", async () => {
    const recipient = "nomail@example.com";
    const { id, link, emailed } = await invite(recipient, false);
    expect(emailed).toBe(false);
    expect(link).toMatch(/^\/invite#org=.+&token=.+$/);
    expect(await jobOf(id)).toEqual([]);
    const { rows } = await withOrgContext(db(), orgId, (tx) =>
      tx.execute(
        sql`select 1 from core.email_deliveries where recipient = ${recipient}`,
      ),
    );
    expect(rows).toHaveLength(0);
  });

  it("sends nothing for an invitation replaced before its job runs", async () => {
    const recipient = "twice@example.com";
    const first = await invite(recipient);
    await passInterval(recipient);
    const second = await invite(recipient);
    const transport = fakeTransport();

    const stale = await onlyJobOf(first.id);
    // Recorded as failed for good, not tried again.
    expect(await run(stale.job, transport)).toBe("failed");
    expect(transport.send).not.toHaveBeenCalled();
    expect(await delivery(stale.body.data["deliveryId"])).toMatchObject({
      status: "failed",
      error_code: "error.invitation.invalid",
    });

    const fresh = await onlyJobOf(second.id);
    expect(await run(fresh.job, transport)).toBe("sent");
    const text = transport.send.mock.calls[0]?.[0].text ?? "";
    expect(text).toContain(tokenOf(second.link));
    expect(text).not.toContain(tokenOf(first.link));
  });

  it("sends nothing for an invitation revoked, accepted or expired since", async () => {
    const changes = {
      revoked: sql`revoked_at = now()`,
      accepted: sql`accepted_at = now()`,
      expired: sql`expires_at = now() - interval '1 second'`,
    };
    for (const [name, change] of Object.entries(changes)) {
      const { id } = await invite(`${name}@example.com`);
      await withOrgContext(db(), orgId, (tx) =>
        tx.execute(sql`update core.invitation set ${change} where id = ${id}`),
      );
      const { body, job } = await onlyJobOf(id);
      const transport = fakeTransport();
      expect(await run(job, transport)).toBe("failed");
      expect(transport.send).not.toHaveBeenCalled();
      expect(await delivery(body.data["deliveryId"])).toMatchObject({
        status: "failed",
        error_code: "error.invitation.invalid",
      });
    }
  });

  it("sends with an organization name that holds line breaks", async () => {
    const otherOrg = randomUUID();
    const name = "Acme\r\nBcc: x@example.com\tStudio";
    await withOrgContext(db(), otherOrg, (tx) =>
      tx.execute(
        sql`insert into core.organization (org_id, slug, name) values (${otherOrg}, 'acme', ${name})`,
      ),
    );
    const { id } = await createInvitation(
      db(),
      {
        orgId: otherOrg,
        email: "acme@example.com",
        role: "member",
        invitedBy: inviter,
      },
      { encryptionKey: TEST_KEY },
    );
    const { rows } = await withOrgContext(db(), otherOrg, (tx) =>
      tx.execute<{ body: { data: Record<string, unknown> } }>(
        sql`select body from core.outbox where body->'data'->>'ref' = ${id}`,
      ),
    );
    const body = rows[0]?.body;
    if (!body) throw new Error("no job in the outbox");
    expect(JSON.stringify(body)).not.toContain("Acme");

    // The real SMTP transport, which refuses a line break in the subject,
    // in front of a fake mail server.
    const sendMail = vi.fn<SmtpClient["sendMail"]>(async () => ({
      messageId: "<sent@example.com>",
    }));
    const config = readEmailConfig({
      SMTP_URL: "smtp://mail.example.com",
      EMAIL_FROM: "noreply@example.com",
    });
    if (config.status !== "configured") throw new Error("config not read");
    const transport = createSmtpTransport(config, {
      createClient: () => ({ sendMail }),
    });
    expect(await run({ orgId: otherOrg, data: body.data }, transport)).toBe(
      "sent",
    );
    expect(sendMail.mock.calls[0]?.[0].subject).toBe(
      "Invitation to join Acme Bcc: x@example.com Studio on MediaApp",
    );

    const { rows: records } = await withOrgContext(db(), otherOrg, (tx) =>
      tx.execute<{ row: string }>(
        sql`select row_to_json(d)::text as row from core.email_deliveries d where id = ${String(body.data["deliveryId"])}`,
      ),
    );
    expect(JSON.parse(records[0]?.row ?? "{}")).toMatchObject({
      status: "sent",
    });
    expect(records[0]?.row).not.toContain("Acme");
    expect(records[0]?.row).not.toContain("Invitation to join");
  });

  it("writes in the recipient's profile language, otherwise in the organization's default language", async () => {
    await addUser("arabic@example.com", "ar");
    await addUser("english@example.com", "en");
    await addUser("unset@example.com", null);
    const setDefault = (language: "en" | "ar") =>
      updateOrganizationSettings(db(), orgId, { defaultLanguage: language });
    const cases = [
      ["en", "arabic@example.com", "ar"],
      ["en", "unset@example.com", "en"],
      ["en", "stranger@example.com", "en"],
      ["ar", "english@example.com", "en"],
      ["ar", "unset@example.com", "ar"],
      ["ar", "stranger@example.com", "ar"],
    ] as const;
    try {
      for (const [language, recipient, locale] of cases) {
        await setDefault(language);
        await passInterval(recipient);
        const { id } = await invite(recipient);
        const { body, job } = await onlyJobOf(id);
        expect({ language, recipient, locale: body.data["locale"] }).toEqual({
          language,
          recipient,
          locale,
        });
        const transport = fakeTransport();
        expect(await run(job, transport)).toBe("sent");
        const message = transport.send.mock.calls[0]?.[0];
        expect(message?.html).toContain(
          locale === "ar"
            ? '<html lang="ar" dir="rtl">'
            : '<html lang="en" dir="ltr">',
        );
        expect(message?.subject).toBe(
          locale === "ar"
            ? "دعوة للانضمام إلى Alpha & <Co> على MediaApp"
            : "Invitation to join Alpha & <Co> on MediaApp",
        );
      }
    } finally {
      await setDefault("en");
    }
  });
});
