// Invitations, organization switching and the per-request membership check.
import {
  type Cache,
  acceptInvitation,
  openSetup,
  syncMultiTenant,
  withOrgContext,
} from "@mediaapp/core";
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

describe("organizations and invitations", () => {
  let database: TestDatabase;
  let cache: Cache;
  let app: FastifyInstance;
  let owner: string;
  let orgA: string;
  let orgB: string;

  const request = (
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

  const invite = async (
    cookie: string,
    email: string,
    role = "member",
  ): Promise<{ org: string; token: string }> => {
    const response = await request(
      "POST",
      "/api/organizations/current/invitations",
      cookie,
      { email, role },
    );
    expect(response.statusCode).toBe(201);
    const link = new URL(response.json().link, "http://app");
    return {
      org: link.searchParams.get("org") ?? "",
      token: link.searchParams.get("token") ?? "",
    };
  };

  /** Accepts as a new account and returns its session cookie. */
  const join = async (
    invitation: { org: string; token: string },
    name = "Member",
  ) => {
    const response = await request(
      "POST",
      "/api/invitations/accept",
      undefined,
      {
        ...invitation,
        name,
        password: PASSWORD,
      },
    );
    expect(response.statusCode).toBe(201);
    return cookiesFrom(response.headers["set-cookie"]);
  };

  const signIn = async (email: string) => {
    const response = await request(
      "POST",
      "/api/auth/sign-in/email",
      undefined,
      {
        email,
        password: PASSWORD,
      },
    );
    expect(response.statusCode).toBe(200);
    return cookiesFrom(response.headers["set-cookie"]);
  };

  const select = (cookie: string, orgId: string) =>
    request("POST", "/api/session/organization", cookie, { orgId });

  const currentOrg = (cookie: string) =>
    request("GET", "/api/organizations/current", cookie);

  const membershipCount = async (orgId: string, email: string) => {
    const rows = await withOrgContext(database.client.db, orgId, (tx) =>
      tx.execute(
        sql`select 1 from core.membership m join auth.user u on u.id = m.user_id where m.org_id = ${orgId} and u.email = ${email}`,
      ),
    );
    return rows.rows.length;
  };

  beforeAll(async () => {
    database = await createTestDatabase();
    cache = await createTestCache();
    await syncMultiTenant(database.client.db, true);
    app = buildTestApp(database.client, cache, { multiTenant: true });

    const token = await openSetup(database.client.db);
    const setup = await request("POST", "/api/setup", undefined, {
      token,
      email: "owner@example.com",
      name: "Owner",
      password: PASSWORD,
      organization: { name: "Alpha", slug: "alpha" },
    });
    expect(setup.statusCode).toBe(201);
    owner = cookiesFrom(setup.headers["set-cookie"]);
    orgA = setup.json().orgId;

    const second = await request("POST", "/api/organizations", owner, {
      name: "Beta",
      slug: "beta",
    });
    expect(second.statusCode).toBe(201);
    orgB = second.json().orgId;
  });

  afterAll(async () => {
    await app.close();
    cache.disconnect();
    await database.drop();
  });

  describe("invitations", () => {
    it("stores only the hash of the secret", async () => {
      const { token } = await invite(owner, "hash@example.com");
      const { rows } = await database.client.pool.query(
        "select row_to_json(i)::text as row from core.invitation i",
      );
      // RLS hides every row outside a transaction scoped to the organization.
      expect(rows).toHaveLength(0);
      const scoped = await withOrgContext(database.client.db, orgA, (tx) =>
        tx.execute(
          sql`select row_to_json(i)::text as row from core.invitation i`,
        ),
      );
      expect(scoped.rows.length).toBeGreaterThan(0);
      for (const row of scoped.rows) {
        expect(String(row["row"])).not.toContain(token);
      }
    });

    it("shows the invitation without its secret", async () => {
      const invitation = await invite(owner, "preview@example.com", "admin");
      const response = await request(
        "GET",
        `/api/invitations/preview?org=${invitation.org}&token=${invitation.token}`,
      );
      expect(response.json()).toEqual({
        email: "preview@example.com",
        role: "admin",
        organizationName: "Alpha",
      });
    });

    it("is accepted once, creating one membership with the invited role", async () => {
      const invitation = await invite(owner, "once@example.com", "admin");
      const cookie = await join(invitation);
      expect((await currentOrg(cookie)).json()).toEqual({
        orgId: orgA,
        role: "admin",
      });

      const again = await request(
        "POST",
        "/api/invitations/accept",
        undefined,
        {
          ...invitation,
          name: "Again",
          password: PASSWORD,
        },
      );
      expect(again.statusCode).toBe(400);
      expect(again.json().code).toBe("error.invitation.invalid");
      expect(await membershipCount(orgA, "once@example.com")).toBe(1);
    });

    it("gives the new account the invited email, verified", async () => {
      await join(await invite(owner, "fixed@example.com"));
      const { rows } = await database.client.pool.query(
        "select email_verified from auth.user where email = 'fixed@example.com'",
      );
      expect(rows).toEqual([{ email_verified: true }]);
    });

    it("produces one membership from concurrent acceptances", async () => {
      // A member of Beta accepts an Alpha invitation from four requests at once.
      await select(owner, orgB);
      const cookie = await join(await invite(owner, "race@example.com"));
      await select(owner, orgA);
      const invitation = await invite(owner, "race@example.com");

      const results = await Promise.all(
        [1, 2, 3, 4].map(() =>
          request("POST", "/api/invitations/accept", cookie, invitation),
        ),
      );
      expect(results.filter((r) => r.statusCode === 200)).toHaveLength(1);
      for (const r of results.filter((r) => r.statusCode !== 200)) {
        expect(r.json().code).toBe("error.invitation.invalid");
      }
      expect(await membershipCount(orgA, "race@example.com")).toBe(1);
    });

    it("fails once expired", async () => {
      const invitation = await invite(owner, "late@example.com");
      await withOrgContext(database.client.db, orgA, (tx) =>
        tx.execute(
          sql`update core.invitation set expires_at = now() - interval '1 second' where email = 'late@example.com'`,
        ),
      );
      const response = await request(
        "POST",
        "/api/invitations/accept",
        undefined,
        {
          ...invitation,
          name: "Late",
          password: PASSWORD,
        },
      );
      expect(response.json().code).toBe("error.invitation.invalid");
    });

    it("revokes the earlier invitation when the email is invited again", async () => {
      const first = await invite(owner, "twice@example.com");
      const second = await invite(owner, "twice@example.com");
      const stale = await request(
        "POST",
        "/api/invitations/accept",
        undefined,
        {
          ...first,
          name: "Twice",
          password: PASSWORD,
        },
      );
      expect(stale.json().code).toBe("error.invitation.invalid");
      await join(second);
    });

    it("refuses a different signed-in email and stays usable", async () => {
      const invitation = await invite(owner, "right@example.com");
      const wrong = await join(await invite(owner, "wrong@example.com"));
      const refused = await request(
        "POST",
        "/api/invitations/accept",
        wrong,
        invitation,
      );
      expect(refused.statusCode).toBe(403);
      expect(refused.json().code).toBe("error.invitation.email_mismatch");
      await join(invitation);
    });

    it("refuses an unverified email", async () => {
      const invitation = await invite(owner, "unverified@example.com");
      await expect(
        acceptInvitation(database.client.db, invitation.org, invitation.token, {
          id: crypto.randomUUID(),
          email: "unverified@example.com",
          emailVerified: false,
        }),
      ).rejects.toMatchObject({ code: "error.invitation.email_unverified" });
    });

    it("compares emails ignoring case", async () => {
      const cookie = await join(await invite(owner, "Mixed.Case@Example.com"));
      await select(owner, orgB);
      const invitation = await invite(owner, "MIXED.CASE@example.COM");
      await select(owner, orgA);
      const response = await request(
        "POST",
        "/api/invitations/accept",
        cookie,
        invitation,
      );
      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({ orgId: orgB, role: "member" });
    });

    it("fails with another organization's id, and is invisible from it", async () => {
      const invitation = await invite(owner, "elsewhere@example.com");
      const response = await request(
        "GET",
        `/api/invitations/preview?org=${orgB}&token=${invitation.token}`,
      );
      expect(response.json().code).toBe("error.invitation.invalid");

      const fromB = await withOrgContext(database.client.db, orgB, (tx) =>
        tx.execute(
          sql`select 1 from core.invitation where email = 'elsewhere@example.com'`,
        ),
      );
      expect(fromB.rows).toHaveLength(0);
    });

    it("emails the link instead of returning it when a sender exists", async () => {
      const sent: [string, string][] = [];
      const withSender = buildTestApp(database.client, cache, {
        multiTenant: true,
        sendInvitation: async (to, link) => {
          sent.push([to, link]);
        },
      });
      const response = await withSender.inject({
        method: "POST",
        url: "/api/organizations/current/invitations",
        headers: { ...ORIGIN, cookie: owner },
        payload: { email: "mailed@example.com", role: "member" },
      });
      await withSender.close();
      expect(response.statusCode).toBe(201);
      expect(response.json().link).toBeUndefined();
      expect(sent).toEqual([["mailed@example.com", expect.any(String)]]);
      expect(sent[0]?.[1]).toMatch(/^\/invite\?org=.+&token=.+$/);
    });

    it("lets only owners and admins invite", async () => {
      const member = await join(await invite(owner, "plain@example.com"));
      const response = await request(
        "POST",
        "/api/organizations/current/invitations",
        member,
        { email: "someone@example.com", role: "member" },
      );
      expect(response.statusCode).toBe(403);
      expect(response.json().code).toBe("error.permission.denied");
    });
  });

  describe("organization switching and membership", () => {
    it("lists the user's organizations", async () => {
      const response = await request("GET", "/api/organizations", owner);
      expect(
        response
          .json()
          .map((o: { slug: string; role: string }) => [o.slug, o.role]),
      ).toEqual([
        ["alpha", "owner"],
        ["beta", "owner"],
      ]);
    });

    it("switches between organizations the user belongs to", async () => {
      expect((await select(owner, orgB)).statusCode).toBe(204);
      expect((await currentOrg(owner)).json().orgId).toBe(orgB);
      expect((await select(owner, orgA)).statusCode).toBe(204);
      expect((await currentOrg(owner)).json().orgId).toBe(orgA);
    });

    it("refuses to select an organization the user is not in", async () => {
      const member = await join(await invite(owner, "outsider@example.com"));
      const response = await select(member, orgB);
      expect(response.statusCode).toBe(403);
      expect(response.json().code).toBe("error.organization.not_member");
    });

    it("rejects a removed member on their very next request", async () => {
      const member = await join(await invite(owner, "removed@example.com"));
      // The first request caches the membership.
      expect((await currentOrg(member)).statusCode).toBe(200);
      const { rows } = await database.client.pool.query(
        "select id from auth.user where email = 'removed@example.com'",
      );
      const removal = await request(
        "DELETE",
        `/api/organizations/current/members/${rows[0].id}`,
        owner,
      );
      expect(removal.statusCode).toBe(204);

      const next = await currentOrg(member);
      expect(next.statusCode).toBe(403);
      expect(next.json().code).toBe("error.organization.not_member");
      // The session no longer points at the organization.
      expect((await currentOrg(member)).json().code).toBe(
        "error.organization.not_selected",
      );
    });

    it("keeps the last owner", async () => {
      const { rows } = await database.client.pool.query(
        "select id from auth.user where email = 'owner@example.com'",
      );
      const response = await request(
        "DELETE",
        `/api/organizations/current/members/${rows[0].id}`,
        owner,
      );
      expect(response.statusCode).toBe(409);
      expect(response.json().code).toBe("error.organization.last_owner");
      expect((await currentOrg(owner)).json().role).toBe("owner");
    });

    it("signs in existing users with their password", async () => {
      const cookie = await signIn("plain@example.com");
      expect((await select(cookie, orgA)).statusCode).toBe(204);
    });
  });

  describe("removing members", () => {
    let orgC: string;
    let otherOwner: string;
    let admin: string;
    let otherAdmin: string;
    let member: string;

    const userId = async (email: string): Promise<string> => {
      const { rows } = await database.client.pool.query(
        "select id from auth.user where email = $1",
        [email],
      );
      return rows[0].id;
    };

    const remove = async (cookie: string, email: string) =>
      request(
        "DELETE",
        `/api/organizations/current/members/${await userId(email)}`,
        cookie,
      );

    beforeAll(async () => {
      const created = await request("POST", "/api/organizations", owner, {
        name: "Gamma",
        slug: "gamma",
      });
      orgC = created.json().orgId;
      expect((await select(owner, orgC)).statusCode).toBe(204);
      otherOwner = await join(
        await invite(owner, "owner2@gamma.example", "owner"),
      );
      admin = await join(await invite(owner, "admin1@gamma.example", "admin"));
      otherAdmin = await join(
        await invite(owner, "admin2@gamma.example", "admin"),
      );
      member = await join(await invite(owner, "member1@gamma.example"));
    });

    afterAll(async () => {
      await select(owner, orgA);
    });

    it("refuses an admin removing an owner", async () => {
      const response = await remove(admin, "owner@example.com");
      expect(response.statusCode).toBe(403);
      expect(response.json().code).toBe("error.permission.denied");
      expect(await membershipCount(orgC, "owner@example.com")).toBe(1);
    });

    it("refuses an admin removing another admin", async () => {
      const response = await remove(admin, "admin2@gamma.example");
      expect(response.statusCode).toBe(403);
      expect(response.json().code).toBe("error.permission.denied");
      expect(await membershipCount(orgC, "admin2@gamma.example")).toBe(1);
    });

    it("refuses a member removing anyone else", async () => {
      const response = await remove(member, "admin1@gamma.example");
      expect(response.statusCode).toBe(403);
      expect(response.json().code).toBe("error.permission.denied");
      expect(await membershipCount(orgC, "admin1@gamma.example")).toBe(1);
    });

    it("lets an admin remove a member", async () => {
      const removed = await join(await invite(owner, "member2@gamma.example"));
      expect((await currentOrg(removed)).statusCode).toBe(200);
      const response = await remove(admin, "member2@gamma.example");
      expect(response.statusCode).toBe(204);
      expect(await membershipCount(orgC, "member2@gamma.example")).toBe(0);
    });

    it("lets an owner remove an admin and another owner", async () => {
      const adminRemoval = await remove(owner, "admin2@gamma.example");
      expect(adminRemoval.statusCode).toBe(204);
      expect((await currentOrg(otherAdmin)).statusCode).toBe(403);
      const ownerRemoval = await remove(otherOwner, "owner@example.com");
      expect(ownerRemoval.statusCode).toBe(204);
      expect(await membershipCount(orgC, "owner@example.com")).toBe(0);
    });

    it("lets anyone remove themselves", async () => {
      const memberLeaves = await remove(member, "member1@gamma.example");
      expect(memberLeaves.statusCode).toBe(204);
      const adminLeaves = await remove(admin, "admin1@gamma.example");
      expect(adminLeaves.statusCode).toBe(204);
      expect(await membershipCount(orgC, "member1@gamma.example")).toBe(0);
      expect(await membershipCount(orgC, "admin1@gamma.example")).toBe(0);
    });

    it("keeps the last owner even when they remove themselves", async () => {
      const response = await remove(otherOwner, "owner2@gamma.example");
      expect(response.statusCode).toBe(409);
      expect(response.json().code).toBe("error.organization.last_owner");
      expect(await membershipCount(orgC, "owner2@gamma.example")).toBe(1);
    });

    it("answers for a user who is not a member", async () => {
      const response = await remove(otherOwner, "member1@gamma.example");
      expect(response.statusCode).toBe(404);
      expect(response.json().code).toBe("error.organization.member_not_found");
    });
  });

  describe("trusted origins", () => {
    const UNTRUSTED = "https://evil.example";

    const stateChanging: [
      "POST" | "DELETE",
      string,
      Record<string, unknown>?,
    ][] = [
      ["POST", "/api/setup", {}],
      ["POST", "/api/organizations", { name: "Delta", slug: "delta" }],
      ["POST", "/api/session/organization", {}],
      [
        "POST",
        "/api/organizations/current/invitations",
        { email: "x@example.com", role: "member" },
      ],
      [
        "DELETE",
        "/api/organizations/current/members/00000000-0000-0000-0000-000000000000",
      ],
      ["POST", "/api/invitations/accept", {}],
    ];

    for (const [method, url, payload] of stateChanging) {
      it(`refuses ${method} ${url} from an untrusted origin`, async () => {
        const response = await app.inject({
          method,
          url,
          headers: { origin: UNTRUSTED, cookie: owner },
          ...(payload ? { payload } : {}),
        });
        expect(response.statusCode).toBe(403);
        expect(response.json().code).toBe("error.request.origin_untrusted");
      });
    }

    it("refuses a request with cookies and no origin", async () => {
      const response = await app.inject({
        method: "POST",
        url: "/api/organizations",
        headers: { cookie: owner },
        payload: { name: "Delta", slug: "delta" },
      });
      expect(response.statusCode).toBe(403);
      expect(response.json().code).toBe("error.request.origin_untrusted");
    });

    it("refuses a cross-site browser request without cookies", async () => {
      const response = await app.inject({
        method: "POST",
        url: "/api/invitations/accept",
        headers: { origin: UNTRUSTED, "sec-fetch-site": "cross-site" },
        payload: {},
      });
      expect(response.statusCode).toBe(403);
      expect(response.json().code).toBe("error.request.origin_untrusted");
    });

    it("accepts a trusted Referer when Origin is absent", async () => {
      const response = await app.inject({
        method: "POST",
        url: "/api/session/organization",
        headers: { cookie: owner, referer: `${TEST_ORIGIN}/settings` },
        payload: { orgId: orgA },
      });
      expect(response.statusCode).toBe(204);
    });

    it("lets a client with no cookies and no browser headers through", async () => {
      const response = await app.inject({
        method: "POST",
        url: "/api/invitations/accept",
        payload: {},
      });
      // Past the origin check, the request fails its own validation.
      expect(response.statusCode).toBe(400);
      expect(response.json().code).toBe("error.request.invalid");
    });

    it("is enforced by Better Auth on its own routes too", async () => {
      const response = await app.inject({
        method: "POST",
        url: "/api/auth/sign-out",
        headers: { origin: UNTRUSTED, cookie: owner },
      });
      expect(response.statusCode).toBe(403);
      expect((await currentOrg(owner)).statusCode).toBe(200);
    });
  });

  describe("request validation", () => {
    it("refuses an invalid body with our codes", async () => {
      const response = await request(
        "POST",
        "/api/organizations/current/invitations",
        owner,
        { email: "not an address", role: "boss", note: "hi" },
      );
      expect(response.statusCode).toBe(400);
      expect(response.json()).toEqual({
        code: "error.request.invalid",
        params: {
          issues: [
            {
              in: "body",
              field: "email",
              code: "invalid_format",
              format: "email",
            },
            {
              in: "body",
              field: "role",
              code: "invalid_value",
              allowed: ["owner", "admin", "member"],
            },
            { in: "body", field: "note", code: "unknown_field" },
          ],
        },
      });
    });

    it("reports missing fields and limits", async () => {
      const response = await request("POST", "/api/organizations", owner, {
        name: "x".repeat(201),
      });
      expect(response.statusCode).toBe(400);
      expect(response.json().params.issues).toEqual([
        { in: "body", field: "name", code: "too_long", maximum: 200 },
        { in: "body", field: "slug", code: "missing" },
      ]);
    });

    it("refuses an invalid query", async () => {
      const response = await request(
        "GET",
        `/api/invitations/preview?org=nope&token=${"t".repeat(129)}`,
      );
      expect(response.statusCode).toBe(400);
      expect(response.json().params.issues).toEqual([
        { in: "query", field: "org", code: "invalid_format", format: "uuid" },
        { in: "query", field: "token", code: "too_long", maximum: 128 },
      ]);
    });

    it("refuses an invalid route parameter", async () => {
      const response = await request(
        "DELETE",
        "/api/organizations/current/members/42",
        owner,
      );
      expect(response.statusCode).toBe(400);
      expect(response.json().params.issues).toEqual([
        {
          in: "params",
          field: "userId",
          code: "invalid_format",
          format: "uuid",
        },
      ]);
    });

    it("needs a name and password to accept as a new account", async () => {
      const invitation = await invite(owner, "nameless@example.com");
      const response = await request(
        "POST",
        "/api/invitations/accept",
        undefined,
        invitation,
      );
      expect(response.statusCode).toBe(400);
      expect(response.json().params.issues).toEqual([
        { in: "body", field: "name", code: "missing" },
        { in: "body", field: "password", code: "missing" },
      ]);
    });

    it("trims and lower-cases emails before they reach core", async () => {
      const invitation = await invite(owner, "  Mixed@Example.COM ");
      const preview = await request(
        "GET",
        `/api/invitations/preview?org=${invitation.org}&token=${invitation.token}`,
      );
      expect(preview.json().email).toBe("mixed@example.com");
    });
  });
});
