// Pending invitations and where their emails stand, Resend and Copy link
// (#104, step 6), and Revoke (#71). Email is a fake transport passed in; nothing is sent.
import {
  type Cache,
  invitationDelivery,
  openSetup,
  syncMultiTenant,
  withOrgContext,
} from "@mediaapp/core/host";
import { INVITATION_EMAIL_INTERVAL, accountRoutes } from "@mediaapp/shared";
import { sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import {
  TEST_ORIGIN,
  type TestDatabase,
  buildTestApp,
  cookiesFrom,
  createTestCache,
  createTestDatabase,
} from "./testing.ts";

const ORIGIN = { origin: TEST_ORIGIN };
const PASSWORD = "correct horse battery";
const INVITATIONS = "/api/organizations/current/invitations";
const renewUrl = (id: string) => `${INVITATIONS}/${id}/renew`;

const valuesOf = (link: string) => {
  const values = new URLSearchParams(link.slice(link.indexOf("#") + 1));
  return { org: values.get("org") ?? "", token: values.get("token") ?? "" };
};

describe("pending invitations", () => {
  let database: TestDatabase;
  let cache: Cache;
  /** The install with email set up. */
  let mailing: FastifyInstance;
  /** The same install with no email. */
  let plain: FastifyInstance;
  let owner: string;
  let admin: string;
  let member: string;
  let orgId: string;

  const request = (
    app: FastifyInstance,
    method: "GET" | "POST" | "DELETE",
    url: string,
    cookie?: string,
    payload?: Record<string, unknown>,
  ) =>
    app.inject({
      method,
      url,
      headers: { ...ORIGIN, ...(cookie ? { cookie } : {}) },
      ...(payload ? { payload } : {}),
    });

  const list = async (app: FastifyInstance, cookie = owner) => {
    const response = await request(app, "GET", INVITATIONS, cookie);
    expect(response.statusCode).toBe(200);
    return {
      raw: response.body,
      ...accountRoutes.listInvitations.schema.response[200].parse(
        response.json(),
      ),
    };
  };

  const listed = async (email: string) =>
    (await list(mailing)).invitations.find(
      (invitation) => invitation.email === email,
    );

  const invite = async (
    app: FastifyInstance,
    email: string,
    role = "member",
    cookie = owner,
  ) => {
    const response = await request(app, "POST", INVITATIONS, cookie, {
      email,
      role,
    });
    expect(response.statusCode).toBe(201);
    return response.json() as { id: string; link?: string; emailed: boolean };
  };

  /** Whether a link still opens its invitation. */
  const opens = async (link: string) =>
    (
      await request(
        plain,
        "POST",
        "/api/invitations/preview",
        undefined,
        valuesOf(link),
      )
    ).statusCode === 200;

  const join = async (link: string, name: string) => {
    const response = await request(
      plain,
      "POST",
      "/api/invitations/accept",
      undefined,
      { ...valuesOf(link), name, password: PASSWORD },
    );
    expect(response.statusCode).toBe(201);
    return cookiesFrom(response.headers["set-cookie"]);
  };

  /** Sets the delivery record of an invitation, as the job would. */
  const deliver = (invitationId: string, status: "sent" | "failed") =>
    withOrgContext(database.client.db, orgId, (tx) =>
      tx.execute(
        sql`update core.email_deliveries d set status = ${status}
              from core.invitation i
             where i.id = ${invitationId} and d.id = i.email_delivery_id`,
      ),
    );

  beforeAll(async () => {
    database = await createTestDatabase();
    cache = await createTestCache();
    await syncMultiTenant(database.client.db, true);
    mailing = buildTestApp(database.client, cache, {
      multiTenant: true,
      email: {
        status: "configured",
        transport: { send: async () => ({ messageId: "<x@example.com>" }) },
        domain: "example.com",
      },
    });
    plain = buildTestApp(database.client, cache, {
      multiTenant: true,
      email: { status: "invalid" },
    });

    const token = await openSetup(database.client.db);
    const setup = await request(plain, "POST", "/api/setup", undefined, {
      token,
      email: "owner@example.com",
      name: "Owner",
      password: PASSWORD,
      organization: { name: "Alpha", slug: "alpha" },
    });
    expect(setup.statusCode).toBe(201);
    owner = cookiesFrom(setup.headers["set-cookie"]);
    orgId = setup.json().orgId;

    const forAdmin = await invite(plain, "admin@example.com", "admin");
    admin = await join(forAdmin.link ?? "", "Admin");
    const forMember = await invite(plain, "member@example.com");
    member = await join(forMember.link ?? "", "Member");
  });

  afterAll(async () => {
    await mailing.close();
    await plain.close();
    cache.disconnect();
    await database.drop();
  });

  it("maps a delivery record to where the email stands", () => {
    expect(invitationDelivery(null, null)).toBe("none");
    expect(invitationDelivery("d", "queued")).toBe("queued");
    expect(invitationDelivery("d", "sent")).toBe("sent");
    expect(invitationDelivery("d", "failed")).toBe("failed");
    // A record that cannot be read is never reported as sent.
    expect(invitationDelivery("d", null)).toBe("queued");
  });

  it("lists each pending invitation with its delivery, and no link", async () => {
    const linked = await invite(plain, "linked@example.com");
    const queued = await invite(mailing, "queued@example.com");
    const sent = await invite(mailing, "sent@example.com", "admin");
    const failed = await invite(mailing, "failed@example.com");
    await deliver(sent.id, "sent");
    await deliver(failed.id, "failed");

    // Emailed or not, the answer to the invite carries the link, once.
    expect(queued.emailed).toBe(true);
    expect(queued.link).toMatch(/^\/invite#org=.+&token=.+$/);
    expect(linked.emailed).toBe(false);
    expect(linked.link).toMatch(/^\/invite#org=.+&token=.+$/);

    const { emailing, invitations, raw } = await list(mailing);
    expect(emailing).toBe(true);
    const byEmail = Object.fromEntries(
      invitations.map(({ email, role, delivery }) => [email, [role, delivery]]),
    );
    expect(byEmail).toMatchObject({
      "linked@example.com": ["member", "none"],
      "queued@example.com": ["member", "queued"],
      "sent@example.com": ["admin", "sent"],
      "failed@example.com": ["member", "failed"],
    });
    // Accepted invitations are not pending.
    expect(byEmail["admin@example.com"]).toBeUndefined();
    // Newest first.
    expect(invitations[0]?.email).toBe("failed@example.com");
    // Nothing of a token, a link or the delivery record but its state.
    for (const invitation of invitations) {
      expect(Object.keys(invitation).sort()).toEqual([
        "createdAt",
        "delivery",
        "email",
        "expiresAt",
        "id",
        "role",
      ]);
    }
    expect(raw).not.toContain(valuesOf(linked.link ?? "").token);
    expect(raw).not.toContain(valuesOf(queued.link ?? "").token);
    expect(raw).not.toContain("token");
    expect(raw).not.toContain("/invite");
  });

  it("says only whether email is set up", async () => {
    // The install's email is invalid here: that is the owners' to see.
    const { emailing, raw } = await list(plain);
    expect(emailing).toBe(false);
    expect(Object.keys(JSON.parse(raw)).sort()).toEqual([
      "emailing",
      "invitations",
    ]);
    expect(raw).not.toContain("invalid");
  });

  it("lets only those who invite read it", async () => {
    expect((await list(mailing, admin)).invitations.length).toBeGreaterThan(0);
    const refused = await request(mailing, "GET", INVITATIONS, member);
    expect(refused.statusCode).toBe(403);
    expect(refused.json().code).toBe("error.permission.denied");
    expect(refused.body).not.toContain("@example.com");
    const anonymous = await request(mailing, "GET", INVITATIONS);
    expect(anonymous.statusCode).toBe(401);
  });

  it("copies a link by replacing the invitation, and the old one stops", async () => {
    const first = await invite(plain, "copy@example.com");
    const response = await request(plain, "POST", renewUrl(first.id), owner, {
      by: "link",
    });
    expect(response.statusCode).toBe(201);
    const renewed = response.json() as { id: string; link: string };
    expect(renewed.id).not.toBe(first.id);
    expect(renewed.link).toMatch(/^\/invite#org=.+&token=.+$/);
    expect(await opens(first.link ?? "")).toBe(false);
    expect(await opens(renewed.link)).toBe(true);
    const pending = (await list(plain)).invitations.filter(
      (invitation) => invitation.email === "copy@example.com",
    );
    expect(pending.map(({ id, delivery }) => [id, delivery])).toEqual([
      [renewed.id, "none"],
    ]);
  });

  it("copies the link of an emailed invitation, which is then not emailed", async () => {
    const first = await invite(mailing, "mailed-copy@example.com");
    await deliver(first.id, "failed");
    const response = await request(mailing, "POST", renewUrl(first.id), owner, {
      by: "link",
    });
    expect(response.statusCode).toBe(201);
    expect(response.json().emailed).toBe(false);
    expect(await opens(response.json().link)).toBe(true);
    expect(await listed("mailed-copy@example.com")).toMatchObject({
      id: response.json().id,
      delivery: "none",
    });
  });

  it("resends by replacing the invitation with a new email and a new link", async () => {
    const first = await invite(mailing, "resend@example.com", "admin");
    await deliver(first.id, "failed");
    const response = await request(mailing, "POST", renewUrl(first.id), owner, {
      by: "email",
    });
    expect(response.statusCode).toBe(201);
    expect(response.json()).toEqual({
      id: expect.any(String),
      link: expect.stringMatching(/^\/invite#org=.+&token=.+$/),
      emailed: true,
    });
    expect(await opens(response.json().link)).toBe(true);
    expect(await opens(first.link ?? "")).toBe(false);
    const renewed = await listed("resend@example.com");
    // The same role, a new invitation, and a new email on its way.
    expect(renewed).toMatchObject({
      id: response.json().id,
      role: "admin",
      delivery: "queued",
    });
    const { rows } = await withOrgContext(database.client.db, orgId, (tx) =>
      tx.execute<{ status: string; revoked: boolean }>(
        sql`select d.status, i.revoked_at is not null as revoked
              from core.invitation i
              join core.email_deliveries d on d.id = i.email_delivery_id
             where i.email = 'resend@example.com'
             order by i.created_at`,
      ),
    );
    expect(rows).toEqual([
      { status: "failed", revoked: true },
      { status: "queued", revoked: false },
    ]);
  });

  /** Moves the emails sent to an address `seconds` into the past. */
  const age = (email: string, seconds: number) =>
    withOrgContext(database.client.db, orgId, (tx) =>
      tx.execute(
        sql`update core.email_deliveries
               set created_at = created_at - make_interval(secs => ${seconds})
             where recipient = ${email}`,
      ),
    );

  const emailsTo = async (email: string) => {
    const { rows } = await withOrgContext(database.client.db, orgId, (tx) =>
      tx.execute<{ count: number }>(
        sql`select count(*)::int as count from core.email_deliveries
             where recipient = ${email}`,
      ),
    );
    return rows[0]?.count;
  };

  it("sends no second email to an address a moment after the first", async () => {
    const email = "twice@example.com";
    const resend = (id: string) =>
      request(mailing, "POST", renewUrl(id), owner, { by: "email" });
    const inviteAgain = () =>
      request(mailing, "POST", INVITATIONS, owner, { email, role: "admin" });
    const first = await invite(mailing, email);
    for (const response of [await resend(first.id), await inviteAgain()]) {
      expect(response.statusCode).toBe(429);
      expect(response.json()).toEqual({
        code: "error.invitation.sent_recently",
        params: {},
      });
    }
    // Refused, nothing changed: the first invitation and its link stand.
    expect(await opens(first.link ?? "")).toBe(true);
    expect(await listed(email)).toMatchObject({ id: first.id, role: "member" });

    // Copy link works, and does not open a way around the wait.
    const copied = await request(mailing, "POST", renewUrl(first.id), owner, {
      by: "link",
    });
    expect(copied.statusCode).toBe(201);
    expect(await opens(copied.json().link)).toBe(true);
    expect((await resend(copied.json().id)).statusCode).toBe(429);
    // Neither does revoking.
    const revoked = await request(
      mailing,
      "DELETE",
      `${INVITATIONS}/${copied.json().id}`,
      owner,
    );
    expect(revoked.statusCode).toBe(204);
    expect((await inviteAgain()).statusCode).toBe(429);
    expect(await emailsTo(email)).toBe(1);

    // Another address is not held back, and this one only for a while.
    await invite(mailing, "someone-else@example.com");
    await age(email, INVITATION_EMAIL_INTERVAL + 1);
    expect((await inviteAgain()).statusCode).toBe(201);
    expect(await emailsTo(email)).toBe(2);
  });

  it("sends one email when it is asked for several times at once", async () => {
    const inviteAll = await Promise.all(
      Array.from({ length: 5 }, () =>
        request(mailing, "POST", INVITATIONS, owner, {
          email: "at-once@example.com",
          role: "member",
        }),
      ),
    );
    expect(inviteAll.map((response) => response.statusCode).sort()).toEqual([
      201, 429, 429, 429, 429,
    ]);
    expect(await emailsTo("at-once@example.com")).toBe(1);

    await age("at-once@example.com", INVITATION_EMAIL_INTERVAL + 1);
    const { id = "" } = (await listed("at-once@example.com")) ?? {};
    const resendAll = await Promise.all(
      Array.from({ length: 5 }, () =>
        request(mailing, "POST", renewUrl(id), owner, { by: "email" }),
      ),
    );
    // The others find the invitation replaced.
    expect(resendAll.map((response) => response.statusCode).sort()).toEqual([
      201, 404, 404, 404, 404,
    ]);
    expect(await emailsTo("at-once@example.com")).toBe(2);
  });

  it("does not resend where email is not set up", async () => {
    const first = await invite(plain, "no-mail@example.com");
    const response = await request(plain, "POST", renewUrl(first.id), owner, {
      by: "email",
    });
    expect(response.statusCode).toBe(409);
    expect(response.json().code).toBe("error.email.not_configured");
    // Nothing was replaced.
    expect(await opens(first.link ?? "")).toBe(true);
  });

  it("renews no invitation that was replaced, accepted or never existed", async () => {
    const first = await invite(plain, "gone@example.com");
    await invite(plain, "gone@example.com");
    for (const id of [first.id, "0198f2c4-7b8e-7a51-9b3c-2f4d6e8a0c99"]) {
      const response = await request(plain, "POST", renewUrl(id), owner, {
        by: "link",
      });
      expect(response.statusCode).toBe(404);
      expect(response.json().code).toBe("error.invitation.not_found");
    }
  });

  it("lets no one renew above their own role, and a member nothing", async () => {
    const forOwner = await invite(plain, "next-owner@example.com", "owner");
    const byAdmin = await request(plain, "POST", renewUrl(forOwner.id), admin, {
      by: "link",
    });
    expect(byAdmin.statusCode).toBe(403);
    expect(byAdmin.json().code).toBe("error.permission.denied");
    expect(await opens(forOwner.link ?? "")).toBe(true);

    const forMember = await invite(plain, "by-admin@example.com", "member");
    const byMember = await request(
      plain,
      "POST",
      renewUrl(forMember.id),
      member,
      { by: "link" },
    );
    expect(byMember.statusCode).toBe(403);
    expect(byMember.body).not.toContain("token");
    const allowed = await request(
      plain,
      "POST",
      renewUrl(forMember.id),
      admin,
      { by: "link" },
    );
    expect(allowed.statusCode).toBe(201);
  });

  const revoke = (id: string, cookie?: string) =>
    request(plain, "DELETE", `${INVITATIONS}/${id}`, cookie);

  it("revokes a pending invitation, whose link then opens nothing", async () => {
    const pending = await invite(plain, "revoked@example.com");
    const response = await revoke(pending.id, admin);
    expect(response.statusCode).toBe(204);
    expect(response.body).toBe("");
    expect(await opens(pending.link ?? "")).toBe(false);
    expect(await listed("revoked@example.com")).toBeUndefined();
    const accepted = await request(
      plain,
      "POST",
      "/api/invitations/accept",
      undefined,
      { ...valuesOf(pending.link ?? ""), name: "Late", password: PASSWORD },
    );
    expect(accepted.statusCode).toBe(400);
    expect(accepted.json().code).toBe("error.invitation.invalid");
    // The address can be invited again.
    const again = await invite(plain, "revoked@example.com");
    expect(await opens(again.link ?? "")).toBe(true);
  });

  it("revokes no invitation that was revoked, accepted or never existed", async () => {
    const pending = await invite(plain, "revoke-twice@example.com");
    expect((await revoke(pending.id, owner)).statusCode).toBe(204);
    const used = await invite(plain, "joined@example.com");
    await join(used.link ?? "", "Joined");
    for (const id of [
      pending.id,
      used.id,
      "0198f2c4-7b8e-7a51-9b3c-2f4d6e8a0c99",
    ]) {
      const response = await revoke(id, owner);
      expect(response.statusCode).toBe(404);
      expect(response.json().code).toBe("error.invitation.not_found");
    }
  });

  it("lets no one revoke above their own role, and a member nothing", async () => {
    const forOwner = await invite(plain, "co-owner@example.com", "owner");
    const forMember = await invite(plain, "kept@example.com");
    for (const [id, cookie, status] of [
      [forOwner.id, admin, 403],
      [forMember.id, member, 403],
      [forMember.id, undefined, 401],
    ] as const) {
      expect((await revoke(id, cookie)).statusCode).toBe(status);
    }
    expect(await opens(forOwner.link ?? "")).toBe(true);
    expect(await opens(forMember.link ?? "")).toBe(true);
    expect((await revoke(forOwner.id, owner)).statusCode).toBe(204);
  });

  it("renews and revokes no invitation of another organization", async () => {
    const created = await request(plain, "POST", "/api/organizations", owner, {
      name: "Beta",
      slug: "beta",
    });
    expect(created.statusCode).toBe(201);
    const select = (org: string) =>
      request(plain, "POST", "/api/session/organization", owner, {
        orgId: org,
      });
    expect((await select(created.json().orgId)).statusCode).toBe(204);
    const elsewhere = await invite(plain, "other@example.com");
    expect((await select(orgId)).statusCode).toBe(204);

    const response = await request(
      plain,
      "POST",
      renewUrl(elsewhere.id),
      owner,
      { by: "link" },
    );
    expect(response.statusCode).toBe(404);
    expect(response.json().code).toBe("error.invitation.not_found");
    expect((await revoke(elsewhere.id, owner)).statusCode).toBe(404);
    expect(await opens(elsewhere.link ?? "")).toBe(true);
    expect((await list(plain)).raw).not.toContain("other@example.com");
  });
});
