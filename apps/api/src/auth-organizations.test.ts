// Invitations, organization switching and the per-request membership check.
import {
  type Cache,
  acceptInvitation,
  changeMemberRole,
  findRole,
  mayChangeRole,
  openSetup,
  removeMember,
  syncMultiTenant,
  withOrgContext,
} from "@mediaapp/core/host";
import { ROLES, accountRoutes } from "@mediaapp/shared";
import { sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import {
  TEST_ORIGIN,
  type TestDatabase,
  buildTestApp,
  cookiesFrom,
  createTestCache,
  createTestDatabase,
  freshAddress,
  unreachableCache,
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
    method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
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
    const values = new URLSearchParams(link.hash.slice(1));
    return {
      org: values.get("org") ?? "",
      token: values.get("token") ?? "",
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
        "POST",
        "/api/invitations/preview",
        undefined,
        invitation,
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
        "POST",
        "/api/invitations/preview",
        undefined,
        { org: orgB, token: invitation.token },
      );
      expect(response.json().code).toBe("error.invitation.invalid");

      const fromB = await withOrgContext(database.client.db, orgB, (tx) =>
        tx.execute(
          sql`select 1 from core.invitation where email = 'elsewhere@example.com'`,
        ),
      );
      expect(fromB.rows).toHaveLength(0);
    });

    it("queues the email and still returns the link when email is set up", async () => {
      const withEmail = buildTestApp(database.client, cache, {
        multiTenant: true,
        email: {
          status: "configured",
          transport: { send: async () => ({ messageId: "<x@example.com>" }) },
          domain: "example.com",
        },
      });
      const response = await withEmail.inject({
        method: "POST",
        url: "/api/organizations/current/invitations",
        headers: { ...ORIGIN, cookie: owner },
        payload: { email: "mailed@example.com", role: "member" },
      });
      await withEmail.close();
      expect(response.statusCode).toBe(201);
      expect(response.json().link).toMatch(/^\/invite#org=.+&token=.+$/);
      expect(response.json().emailed).toBe(true);
      const { rows } = await withOrgContext(database.client.db, orgA, (tx) =>
        tx.execute<{ status: string }>(
          sql`select status from core.email_deliveries where recipient = 'mailed@example.com'`,
        ),
      );
      expect(rows).toEqual([{ status: "queued" }]);
    });

    it("returns the link and queues no email when email is not set up", async () => {
      const without = buildTestApp(database.client, cache, {
        multiTenant: true,
        email: { status: "not_configured" },
      });
      const response = await without.inject({
        method: "POST",
        url: "/api/organizations/current/invitations",
        headers: { ...ORIGIN, cookie: owner },
        payload: { email: "unmailed@example.com", role: "member" },
      });
      await without.close();
      expect(response.statusCode).toBe(201);
      expect(response.json().link).toMatch(/^\/invite#org=.+&token=.+$/);
      expect(response.json().emailed).toBe(false);
      const { rows } = await withOrgContext(database.client.db, orgA, (tx) =>
        tx.execute(
          sql`select 1 from core.email_deliveries where recipient = 'unmailed@example.com'`,
        ),
      );
      expect(rows).toHaveLength(0);
    });

    it("writes no invitation token to the log", async () => {
      const lines: string[] = [];
      const logged = buildTestApp(
        database.client,
        cache,
        { multiTenant: true },
        {
          logger: {
            level: "trace",
            stream: { write: (line) => lines.push(line) },
          },
        },
      );
      const send = (
        url: string,
        payload: Record<string, unknown>,
        cookie?: string,
      ) =>
        logged.inject({
          method: "POST",
          url,
          headers: { ...ORIGIN, ...(cookie ? { cookie } : {}) },
          payload,
        });
      let token = "";
      const statuses: number[] = [];
      try {
        const made = await send(
          "/api/organizations/current/invitations",
          { email: "logged@example.com", role: "member" },
          owner,
        );
        const link = new URL(made.json().link, "http://app");
        const values = new URLSearchParams(link.hash.slice(1));
        const org = values.get("org") ?? "";
        token = values.get("token") ?? "";

        // Opened, refused, and accepted: every way the token reaches the API.
        for (const payload of [
          { org, token },
          { org: orgB, token },
          { org: "nope", token },
        ]) {
          statuses.push(
            (await send("/api/invitations/preview", payload)).statusCode,
          );
        }
        const accepted = await send("/api/invitations/accept", {
          org,
          token,
          name: "Logged",
          password: PASSWORD,
        });
        statuses.push(accepted.statusCode);
      } finally {
        await logged.close();
      }

      expect(token).not.toBe("");
      expect(statuses).toEqual([200, 400, 400, 201]);
      expect(
        lines.some((line) => line.includes("/api/invitations/preview")),
      ).toBe(true);
      expect(lines.filter((line) => line.includes(token))).toEqual([]);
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

  /** The same cache, with every write and delete held back until `release`. */
  const slowCache = () => {
    let reached = (): void => undefined;
    const atWrite = new Promise<void>((resolve) => (reached = resolve));
    let release = (): void => undefined;
    const held = new Promise<void>((resolve) => (release = resolve));
    type Method = (...values: unknown[]) => unknown;
    const slow = new Proxy(cache, {
      get(target, property) {
        const value: unknown = Reflect.get(target, property);
        if (typeof value !== "function") return value;
        const method = (value as Method).bind(target);
        if (property !== "set" && property !== "del") return method;
        return async (...values: unknown[]) => {
          reached();
          await held;
          return method(...values);
        };
      },
    });
    return { cache: slow, atWrite, release };
  };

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
      // The first owner is the primary owner until they pass that on.
      const passed = await request(
        "PUT",
        "/api/organizations/current/primary-owner",
        owner,
        { userId: await userId("owner2@gamma.example") },
      );
      expect(passed.statusCode).toBe(200);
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

    it("does not let a request of a removed member put their role back in the cache", async () => {
      // A request of the member reads the role from the database just
      // before the removal commits, and writes it to the cache just after.
      // Left alone, the removed member would keep access until it expired.
      const leaver = await join(
        await invite(otherOwner, "leaver1@gamma.example"),
      );
      const leaverId = await userId("leaver1@gamma.example");
      const services = { db: database.client.db, cache };
      const slow = slowCache();

      const reading = findRole(
        { ...services, cache: slow.cache },
        orgC,
        leaverId,
      );
      await slow.atWrite;
      await removeMember(
        services,
        orgC,
        await userId("owner2@gamma.example"),
        leaverId,
      );
      slow.release();
      // The request that was under way keeps what it read.
      expect(await reading).toBe("member");
      // Every request after the removal finds no membership.
      expect(await findRole(services, orgC, leaverId)).toBeUndefined();
      expect(await findRole(services, orgC, leaverId)).toBeUndefined();
      const response = await currentOrg(leaver);
      expect(response.statusCode).toBe(403);
      expect(response.json().code).toBe("error.organization.not_member");
    });

    it("holds no row locked while a removal waits for the cache", async () => {
      // A slow Valkey must not keep the remover's row locked: another
      // removal by the same owner goes through meanwhile. Only the second
      // owner is left in this organization by now.
      await join(await invite(otherOwner, "leaver2@gamma.example"));
      await join(await invite(otherOwner, "leaver3@gamma.example"));
      const ownerId = await userId("owner2@gamma.example");
      const services = { db: database.client.db, cache };
      const slow = slowCache();

      const waiting = removeMember(
        { ...services, cache: slow.cache },
        orgC,
        ownerId,
        await userId("leaver2@gamma.example"),
      );
      await slow.atWrite;
      const meanwhile = removeMember(
        services,
        orgC,
        ownerId,
        await userId("leaver3@gamma.example"),
      ).then(() => "done");
      const late = new Promise<string>((resolve) =>
        setTimeout(() => resolve("still waiting"), 3000),
      );
      expect(await Promise.race([meanwhile, late])).toBe("done");
      // Nothing of the waiting removal has happened yet.
      expect(await membershipCount(orgC, "leaver2@gamma.example")).toBe(1);

      slow.release();
      await waiting;
      expect(await membershipCount(orgC, "leaver2@gamma.example")).toBe(0);
    });

    it("removes no one while the cache cannot be told", async () => {
      // The role would stay cached, so the removal fails as a whole.
      await join(await invite(otherOwner, "leaver4@gamma.example"));
      const down = unreachableCache();
      await expect(
        removeMember(
          { db: database.client.db, cache: down },
          orgC,
          await userId("owner2@gamma.example"),
          await userId("leaver4@gamma.example"),
        ),
      ).rejects.toMatchObject({
        code: "error.service.unavailable",
        report: true,
        cause: expect.any(Error) as unknown,
      });
      down.disconnect();
      expect(await membershipCount(orgC, "leaver4@gamma.example")).toBe(1);
    });
  });

  describe("members and their roles", () => {
    const MEMBERS = "/api/organizations/current/members";
    let orgD: string;
    let admin: string;
    let member: string;

    const userId = async (email: string): Promise<string> => {
      const { rows } = await database.client.pool.query(
        "select id from auth.user where email = $1",
        [email],
      );
      return rows[0].id;
    };

    const change = async (cookie: string, email: string, role: string) =>
      request("PATCH", `${MEMBERS}/${await userId(email)}`, cookie, { role });

    const roleOf = async (email: string): Promise<string | undefined> => {
      const id = await userId(email);
      const { rows } = await withOrgContext(database.client.db, orgD, (tx) =>
        tx.execute(
          sql`select role from core.membership where org_id = ${orgD} and user_id = ${id}`,
        ),
      );
      return rows[0]?.["role"] as string | undefined;
    };

    const memberCount = async (orgId: string): Promise<number> => {
      const { rows } = await withOrgContext(database.client.db, orgId, (tx) =>
        tx.execute(sql`select 1 from core.membership where org_id = ${orgId}`),
      );
      return rows.length;
    };

    const ownerCount = async (): Promise<number> => {
      const { rows } = await withOrgContext(database.client.db, orgD, (tx) =>
        tx.execute(
          sql`select 1 from core.membership where org_id = ${orgD} and role = 'owner'`,
        ),
      );
      return rows.length;
    };

    const expectRefused = async (
      response: Awaited<ReturnType<typeof request>>,
      status: number,
      code: string,
    ) => {
      expect(response.statusCode).toBe(status);
      expect(response.json().code).toBe(code);
    };

    beforeAll(async () => {
      const created = await request("POST", "/api/organizations", owner, {
        name: "Epsilon",
        slug: "epsilon",
      });
      orgD = created.json().orgId;
      expect((await select(owner, orgD)).statusCode).toBe(204);
      admin = await join(
        await invite(owner, "admin1@epsilon.example", "admin"),
        "bilal",
      );
      await join(
        await invite(owner, "admin2@epsilon.example", "admin"),
        "Dana",
      );
      member = await join(
        await invite(owner, "member1@epsilon.example"),
        "Amal",
      );
      await join(await invite(owner, "member2@epsilon.example"), "Camille");
    });

    afterAll(async () => {
      await select(owner, orgA);
    });

    it("decides who may give whom which role", () => {
      for (const target of ROLES) {
        for (const next of ROLES) {
          // An owner may give anyone any role.
          expect(mayChangeRole("owner", target, next, false)).toBe(true);
          // A member may change nothing, not even their own role.
          expect(mayChangeRole("member", target, next, false)).toBe(false);
          expect(mayChangeRole("member", "member", next, true)).toBe(false);
          // No one but an owner makes an owner.
          expect(mayChangeRole("admin", target, "owner", false)).toBe(false);
        }
      }
      expect(mayChangeRole("admin", "member", "admin", false)).toBe(true);
      expect(mayChangeRole("admin", "admin", "member", false)).toBe(false);
      expect(mayChangeRole("admin", "owner", "member", false)).toBe(false);
      // Stepping down is allowed, stepping up is not.
      expect(mayChangeRole("admin", "admin", "member", true)).toBe(true);
      expect(mayChangeRole("admin", "admin", "owner", true)).toBe(false);
    });

    it("lists the organization's members by name, for owners and admins", async () => {
      for (const cookie of [owner, admin]) {
        const response = await request("GET", MEMBERS, cookie);
        expect(response.statusCode).toBe(200);
        const { members } =
          accountRoutes.listMembers.schema.response[200].parse(response.json());
        // By name, whatever the case of its first letter.
        expect(
          members.map(({ name, email, role }) => [name, email, role]),
        ).toEqual([
          ["Amal", "member1@epsilon.example", "member"],
          ["bilal", "admin1@epsilon.example", "admin"],
          ["Camille", "member2@epsilon.example", "member"],
          ["Dana", "admin2@epsilon.example", "admin"],
          ["Owner", "owner@example.com", "owner"],
        ]);
        expect(
          members.filter((one) => one.primaryOwner).map(({ name }) => name),
        ).toEqual(["Owner"]);
        // Nothing of the account beyond what the page shows.
        for (const listed of response.json().members) {
          expect(Object.keys(listed).sort()).toEqual([
            "email",
            "joinedAt",
            "name",
            "primaryOwner",
            "role",
            "userId",
          ]);
        }
      }
    });

    it("lists only the current organization", async () => {
      // Another organization of the same owner, with members of its own.
      expect((await select(owner, orgB)).statusCode).toBe(204);
      const response = await request("GET", MEMBERS, owner);
      expect((await select(owner, orgD)).statusCode).toBe(204);
      const emails: string[] = response
        .json()
        .members.map((listed: { email: string }) => listed.email);
      expect(emails).toContain("owner@example.com");
      expect(emails.some((email) => email.endsWith("@epsilon.example"))).toBe(
        false,
      );
      expect(emails).toHaveLength(await memberCount(orgB));
    });

    it("does not list for a member, or without a session", async () => {
      await expectRefused(
        await request("GET", MEMBERS, member),
        403,
        "error.permission.denied",
      );
      await expectRefused(
        await request("GET", MEMBERS),
        401,
        "error.auth.unauthenticated",
      );
    });

    describe("member names", () => {
      const NAMES = "/api/organizations/current/member-names";

      /** A new session with no organization chosen, from its own address. */
      const freshSignIn = async (email: string) => {
        const response = await app.inject({
          method: "POST",
          url: "/api/auth/sign-in/email",
          remoteAddress: freshAddress(),
          headers: ORIGIN,
          payload: { email, password: PASSWORD },
        });
        expect(response.statusCode).toBe(200);
        return cookiesFrom(response.headers["set-cookie"]);
      };

      it("gives every member the names of the organization's members", async () => {
        for (const cookie of [owner, admin, member]) {
          const response = await request("GET", NAMES, cookie);
          expect(response.statusCode).toBe(200);
          const { members } =
            accountRoutes.listMemberNames.schema.response[200].parse(
              response.json(),
            );
          expect(members.map(({ name }) => name).sort()).toEqual([
            "Amal",
            "Camille",
            "Dana",
            "Owner",
            "bilal",
          ]);
          expect(new Set(members.map(({ userId }) => userId)).size).toBe(5);
          expect(members.map(({ userId }) => userId)).toContain(
            await userId("member1@epsilon.example"),
          );
        }
      });

      it("gives only ids, names and who the primary owner is: no email address and no role", async () => {
        const response = await request("GET", NAMES, member);
        expect(Object.keys(response.json())).toEqual(["members"]);
        for (const listed of response.json().members) {
          expect(Object.keys(listed).sort()).toEqual([
            "name",
            "primaryOwner",
            "userId",
          ]);
          expect(listed.primaryOwner).toBe(listed.name === "Owner");
        }
        expect(response.body).not.toContain("@");
        expect(response.body).not.toContain("email");
        expect(response.body).not.toContain("role");
      });

      it("never names members of another organization", async () => {
        // A member of Epsilon and of a third organization, who works in
        // the third one.
        const created = await request("POST", "/api/organizations", owner, {
          name: "Zeta",
          slug: "zeta",
        });
        const orgZ: string = created.json().orgId;
        expect((await select(owner, orgZ)).statusCode).toBe(204);
        const both = await freshSignIn("member1@epsilon.example");
        const accepted = await request(
          "POST",
          "/api/invitations/accept",
          both,
          await invite(owner, "member1@epsilon.example"),
        );
        expect(accepted.statusCode).toBe(200);
        await join(await invite(owner, "only@zeta.example"), "Farid");
        expect((await select(owner, orgD)).statusCode).toBe(204);

        const namesIn = async (orgId: string) => {
          expect((await select(both, orgId)).statusCode).toBe(204);
          const response = await request("GET", NAMES, both);
          expect(response.statusCode).toBe(200);
          return response
            .json()
            .members.map((listed: { name: string }) => listed.name)
            .sort();
        };
        expect(await namesIn(orgZ)).toEqual(["Amal", "Farid", "Owner"]);
        expect(await namesIn(orgD)).toEqual([
          "Amal",
          "Camille",
          "Dana",
          "Owner",
          "bilal",
        ]);
        // A member of Epsilon only never sees Zeta's.
        const { members } = (await request("GET", NAMES, member)).json();
        expect(
          members.some((listed: { name: string }) => listed.name === "Farid"),
        ).toBe(false);
      });

      it("refuses without a session, and without an organization chosen", async () => {
        await expectRefused(
          await request("GET", NAMES),
          401,
          "error.auth.unauthenticated",
        );
        // A fresh sign-in has no organization selected yet.
        await expectRefused(
          await request(
            "GET",
            NAMES,
            await freshSignIn("member2@epsilon.example"),
          ),
          409,
          "error.organization.not_selected",
        );
      });

      it("refuses someone who is no longer a member of the chosen organization", async () => {
        const leaver = await join(
          await invite(owner, "leaver@epsilon.example"),
          "Goli",
        );
        expect(
          (
            await request(
              "DELETE",
              `${MEMBERS}/${await userId("leaver@epsilon.example")}`,
              owner,
            )
          ).statusCode,
        ).toBe(204);
        await expectRefused(
          await request("GET", NAMES, leaver),
          403,
          "error.organization.not_member",
        );
      });
    });

    it("lets an admin make a member an admin, and nothing above", async () => {
      const promoted = await change(admin, "member2@epsilon.example", "admin");
      expect(promoted.statusCode).toBe(200);
      expect(promoted.json()).toEqual({
        userId: await userId("member2@epsilon.example"),
        role: "admin",
      });
      expect(await roleOf("member2@epsilon.example")).toBe("admin");

      await expectRefused(
        await change(admin, "member1@epsilon.example", "owner"),
        403,
        "error.permission.denied",
      );
      expect(await roleOf("member1@epsilon.example")).toBe("member");
    });

    it("refuses an admin changing another admin or an owner", async () => {
      await expectRefused(
        await change(admin, "admin2@epsilon.example", "member"),
        403,
        "error.permission.denied",
      );
      await expectRefused(
        await change(admin, "owner@example.com", "admin"),
        403,
        "error.permission.denied",
      );
      expect(await roleOf("admin2@epsilon.example")).toBe("admin");
      expect(await roleOf("owner@example.com")).toBe("owner");
    });

    it("refuses a member changing any role, their own included", async () => {
      for (const [email, role] of [
        ["member1@epsilon.example", "admin"],
        ["member1@epsilon.example", "member"],
        ["admin1@epsilon.example", "member"],
      ] as const) {
        await expectRefused(
          await change(member, email, role),
          403,
          "error.permission.denied",
        );
      }
      expect(await roleOf("member1@epsilon.example")).toBe("member");
    });

    it("applies the new role on the member's very next request", async () => {
      // The member's role is cached by this request.
      expect((await currentOrg(member)).json().role).toBe("member");
      const promoted = await change(owner, "member1@epsilon.example", "admin");
      expect(promoted.statusCode).toBe(200);
      expect((await currentOrg(member)).json().role).toBe("admin");
      expect((await request("GET", MEMBERS, member)).statusCode).toBe(200);

      const demoted = await change(owner, "member1@epsilon.example", "member");
      expect(demoted.statusCode).toBe(200);
      expect((await currentOrg(member)).json().role).toBe("member");
      expect((await request("GET", MEMBERS, member)).statusCode).toBe(403);
    });

    it("does not let a request that read the old role put it back in the cache", async () => {
      // A request reads the role from the database just before the change
      // commits, and writes it to the cache just after. Left alone, the
      // old role would then be served for the cache's whole lifetime.
      await join(await invite(owner, "racer@epsilon.example"), "Racer");
      const racer = await userId("racer@epsilon.example");
      const services = { db: database.client.db, cache };
      const slow = slowCache();

      const reading = findRole({ ...services, cache: slow.cache }, orgD, racer);
      await slow.atWrite;
      await changeMemberRole(
        services,
        orgD,
        await userId("owner@example.com"),
        racer,
        "admin",
      );
      slow.release();
      // The request that was under way keeps what it read.
      expect(await reading).toBe("member");
      // Every request after the change sees the new role.
      expect(await findRole(services, orgD, racer)).toBe("admin");
      expect(await findRole(services, orgD, racer)).toBe("admin");
    });

    it("holds no row locked while it waits for the cache", async () => {
      // A slow Valkey must not keep the owners' rows locked: another change
      // in the organization goes through meanwhile.
      const racer = await userId("racer@epsilon.example");
      const ownerId = await userId("owner@example.com");
      const services = { db: database.client.db, cache };
      const slow = slowCache();

      const waiting = changeMemberRole(
        { ...services, cache: slow.cache },
        orgD,
        ownerId,
        racer,
        "member",
      );
      await slow.atWrite;
      const meanwhile = changeMemberRole(
        services,
        orgD,
        ownerId,
        await userId("member2@epsilon.example"),
        "admin",
      ).then(() => "done");
      const late = new Promise<string>((resolve) =>
        setTimeout(() => resolve("still waiting"), 3000),
      );
      expect(await Promise.race([meanwhile, late])).toBe("done");
      // Nothing of the waiting change has happened yet.
      expect(await roleOf("racer@epsilon.example")).toBe("admin");

      slow.release();
      await waiting;
      expect(await roleOf("racer@epsilon.example")).toBe("member");
      expect(await findRole(services, orgD, racer)).toBe("member");
      // As the next test finds it.
      await changeMemberRole(services, orgD, ownerId, racer, "admin");
    });

    it("changes no role while the cache cannot be told", async () => {
      // The old role would stay cached, so the change fails as a whole.
      const racer = await userId("racer@epsilon.example");
      const down = unreachableCache();
      await expect(
        changeMemberRole(
          { db: database.client.db, cache: down },
          orgD,
          await userId("owner@example.com"),
          racer,
          "member",
        ),
      ).rejects.toMatchObject({ code: "error.service.unavailable" });
      down.disconnect();
      expect(await roleOf("racer@epsilon.example")).toBe("admin");
    });

    it("lets an admin step down, and not up again", async () => {
      const stepped = await change(admin, "admin1@epsilon.example", "member");
      expect(stepped.statusCode).toBe(200);
      expect(await roleOf("admin1@epsilon.example")).toBe("member");
      await expectRefused(
        await change(admin, "admin1@epsilon.example", "admin"),
        403,
        "error.permission.denied",
      );
    });

    it("keeps the last owner, and lets ownership be handed over", async () => {
      await expectRefused(
        await change(owner, "owner@example.com", "admin"),
        409,
        "error.organization.last_owner",
      );
      expect(await roleOf("owner@example.com")).toBe("owner");

      const handed = await change(owner, "admin2@epsilon.example", "owner");
      expect(handed.statusCode).toBe(200);
      const second = await userId("admin2@epsilon.example");
      const passed = await request(
        "PUT",
        "/api/organizations/current/primary-owner",
        owner,
        { userId: second },
      );
      expect(passed.statusCode).toBe(200);
      const stepped = await change(owner, "owner@example.com", "member");
      expect(stepped.statusCode).toBe(200);
      expect(await roleOf("admin2@epsilon.example")).toBe("owner");
      expect(await roleOf("owner@example.com")).toBe("member");
      // No longer an owner: nothing more to change.
      await expectRefused(
        await change(owner, "admin2@epsilon.example", "admin"),
        403,
        "error.permission.denied",
      );
    });

    /** The answer for an owner who must stay one. */
    const KEPT = expect.stringMatching(
      /^error\.organization\.(last|primary)_owner$/,
    ) as unknown;

    it("keeps one owner when two owners step down at the same moment", async () => {
      // One of the two is the primary owner, who is refused whichever comes
      // first: as the last owner once the other has stepped down, and as
      // the primary owner before that.
      const first = await userId("owner@example.com");
      const second = await userId("admin2@epsilon.example");
      const services = { db: database.client.db, cache };
      for (let round = 0; round < 10; round += 1) {
        await withOrgContext(database.client.db, orgD, (tx) =>
          tx.execute(
            sql`update core.membership set role = 'owner' where org_id = ${orgD} and user_id in (${first}, ${second})`,
          ),
        );
        const settled = await Promise.allSettled([
          changeMemberRole(services, orgD, first, first, "member"),
          changeMemberRole(services, orgD, second, second, "member"),
        ]);
        expect(settled.map((answer) => answer.status).sort()).toEqual([
          "fulfilled",
          "rejected",
        ]);
        expect(
          settled.find((answer) => answer.status === "rejected"),
        ).toMatchObject({ reason: { code: KEPT } });
        expect(await ownerCount()).toBe(1);
      }
    });

    // Makes both members owners again, putting back whichever one left.
    const restoreOwners = async (first: string, second: string) => {
      await withOrgContext(database.client.db, orgD, (tx) =>
        tx.execute(
          sql`insert into core.membership (org_id, user_id, role) values (${orgD}, ${first}, 'owner'), (${orgD}, ${second}, 'owner') on conflict (org_id, user_id) do update set role = 'owner'`,
        ),
      );
    };

    const expectOneRefused = (settled: PromiseSettledResult<void>[]) => {
      expect(settled.map((answer) => answer.status).sort()).toEqual([
        "fulfilled",
        "rejected",
      ]);
      expect(
        settled.find((answer) => answer.status === "rejected"),
      ).toMatchObject({ reason: { code: KEPT } });
    };

    it("keeps one owner when two owners leave at the same moment", async () => {
      // As when they step down: the primary owner is the one who stays.
      const first = await userId("owner@example.com");
      const second = await userId("admin2@epsilon.example");
      const services = { db: database.client.db, cache };
      for (let round = 0; round < 10; round += 1) {
        await restoreOwners(first, second);
        expectOneRefused(
          await Promise.allSettled([
            removeMember(services, orgD, first, first),
            removeMember(services, orgD, second, second),
          ]),
        );
        expect(await ownerCount()).toBe(1);
      }
      await restoreOwners(first, second);
    });

    it("keeps one owner when one owner leaves while the other steps down", async () => {
      const first = await userId("owner@example.com");
      const second = await userId("admin2@epsilon.example");
      const services = { db: database.client.db, cache };
      for (let round = 0; round < 10; round += 1) {
        await restoreOwners(first, second);
        // Alternate who leaves, so both lock orders are taken.
        const [leaving, stepping] =
          round % 2 === 0 ? [first, second] : [second, first];
        expectOneRefused(
          await Promise.allSettled([
            removeMember(services, orgD, leaving, leaving),
            changeMemberRole(services, orgD, stepping, stepping, "member"),
          ]),
        );
        expect(await ownerCount()).toBe(1);
      }
      await restoreOwners(first, second);
    });

    it("tells a plain member nothing about who else is a member", async () => {
      // One is a member of the organization, one of another, one of none.
      const targets = [
        await userId("admin2@epsilon.example"),
        await userId("owner2@gamma.example"),
        crypto.randomUUID(),
      ];
      const self = await userId("member1@epsilon.example");
      const services = { db: database.client.db, cache };
      expect(await roleOf("member1@epsilon.example")).toBe("member");
      for (const target of targets) {
        for (const attempt of [
          () => changeMemberRole(services, orgD, self, target, "member"),
          () => removeMember(services, orgD, self, target),
        ]) {
          await expect(attempt()).rejects.toMatchObject({
            code: "error.permission.denied",
            status: 403,
          });
        }
      }
      const response = await request(
        "PATCH",
        `${MEMBERS}/${crypto.randomUUID()}`,
        member,
        { role: "admin" },
      );
      await expectRefused(response, 403, "error.permission.denied");
    });

    it("leaves the cached role alone when it refuses", async () => {
      const services = { db: database.client.db, cache };
      const plain = await userId("member1@epsilon.example");
      const target = await userId("admin2@epsilon.example");
      const boss = await userId("owner@example.com");
      const stranger = crypto.randomUUID();
      const key = (id: string) => `membership:${orgD}:${id}`;
      await cache.del(key(target));
      expect(await findRole(services, orgD, target)).toBe("owner");
      for (const attempt of [
        () => changeMemberRole(services, orgD, plain, target, "member"),
        () => removeMember(services, orgD, plain, target),
        () => changeMemberRole(services, orgD, boss, stranger, "member"),
        () => removeMember(services, orgD, boss, stranger),
      ]) {
        await expect(attempt()).rejects.toMatchObject({
          code: expect.stringMatching(/denied|member_not_found/) as unknown,
        });
        expect(await cache.get(key(target))).toBe("owner");
        expect(await cache.exists(key(stranger))).toBe(0);
      }
    });

    /** Waits until `count` statements wait for a lock in this database. */
    const waitingForLocks = async (count: number) => {
      const deadline = Date.now() + 3_000;
      for (;;) {
        const { rows } = await database.client.pool.query(
          "select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'",
        );
        if (rows[0].n >= count) return;
        if (Date.now() > deadline) throw new Error("nothing waits for a lock");
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
    };

    it("runs a removal and a role change against each other without a deadlock", async () => {
      // Each acts on the other, so both lock the same two rows. Neither is
      // the primary owner, whom nobody could demote.
      const pair = [
        await userId("owner@example.com"),
        await userId("admin1@epsilon.example"),
      ].sort() as [string, string];
      const services = { db: database.client.db, cache };
      for (const [remover, changer] of [pair, [pair[1], pair[0]] as const]) {
        await restoreOwners(...pair);
        // Hold the row both take first until both wait. One that had taken
        // the other row by then would deadlock with the one ahead of it.
        const running = await withOrgContext(
          database.client.db,
          orgD,
          async (tx) => {
            await tx.execute(
              sql`select 1 from core.membership where org_id = ${orgD} and user_id = ${pair[0]} for update`,
            );
            const change = changeMemberRole(
              services,
              orgD,
              changer,
              remover,
              "member",
            );
            await waitingForLocks(1);
            const removal = removeMember(services, orgD, remover, changer);
            await waitingForLocks(2);
            return { settled: Promise.allSettled([change, removal]) };
          },
        );
        const [change, removal] = await running.settled;
        expect(change.status).toBe("fulfilled");
        // The remover is no longer an owner by the time it is their turn.
        expect(removal).toMatchObject({
          status: "rejected",
          reason: { code: "error.permission.denied" },
        });
      }
      // The second one back to the admin they were.
      const lent = await userId("admin1@epsilon.example");
      await withOrgContext(database.client.db, orgD, (tx) =>
        tx.execute(
          sql`update core.membership set role = 'admin' where org_id = ${orgD} and user_id = ${lent}`,
        ),
      );
    });

    it("answers for someone who is not a member, and for a role that does not exist", async () => {
      const outsider = await userId("owner2@gamma.example");
      const second = await signIn("admin2@epsilon.example");
      expect((await select(second, orgD)).statusCode).toBe(204);
      // Whoever is the owner now asks.
      const asking =
        (await roleOf("owner@example.com")) === "owner" ? owner : second;
      await expectRefused(
        await request("PATCH", `${MEMBERS}/${outsider}`, asking, {
          role: "member",
        }),
        404,
        "error.organization.member_not_found",
      );
      await expectRefused(
        await change(asking, "member2@epsilon.example", "superuser"),
        400,
        "error.request.invalid",
      );
      await expectRefused(
        await request(
          "PATCH",
          `${MEMBERS}/${await userId("member2@epsilon.example")}`,
          asking,
          { role: "member", name: "x" },
        ),
        400,
        "error.request.invalid",
      );
    });
  });

  describe("trusted origins", () => {
    const UNTRUSTED = "https://evil.example";

    const stateChanging: [
      "POST" | "PUT" | "PATCH" | "DELETE",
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
        "PATCH",
        "/api/organizations/current/members/00000000-0000-0000-0000-000000000000",
        { role: "member" },
      ],
      [
        "DELETE",
        "/api/organizations/current/members/00000000-0000-0000-0000-000000000000",
      ],
      [
        "DELETE",
        "/api/organizations/current/invitations/00000000-0000-0000-0000-000000000000",
      ],
      [
        "PUT",
        "/api/organizations/current/primary-owner",
        { userId: "00000000-0000-0000-0000-000000000000" },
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

    it("refuses an invalid invitation preview", async () => {
      const response = await request(
        "POST",
        "/api/invitations/preview",
        undefined,
        { org: "nope", token: "t".repeat(129) },
      );
      expect(response.statusCode).toBe(400);
      expect(response.json().params.issues).toEqual([
        { in: "body", field: "org", code: "invalid_format", format: "uuid" },
        { in: "body", field: "token", code: "too_long", maximum: 128 },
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
        "POST",
        "/api/invitations/preview",
        undefined,
        invitation,
      );
      expect(preview.json().email).toBe("mixed@example.com");
    });

    it("lower-cases ids, so they are cached, compared and removed as one", async () => {
      const member = await join(await invite(owner, "upper@example.com"));
      const { rows } = await database.client.pool.query(
        "select id from auth.user where email = 'upper@example.com'",
      );
      const memberId: string = rows[0].id;
      const upperMember = `/api/organizations/current/members/${memberId.toUpperCase()}`;
      expect((await select(owner, orgA)).statusCode).toBe(204);

      expect((await select(member, orgA.toUpperCase())).statusCode).toBe(204);
      const current = await currentOrg(member);
      expect(current.json()).toEqual({ orgId: orgA, role: "member" });
      expect(await cache.get(`membership:${orgA}:${memberId}`)).toBe("member");
      expect(
        await cache.get(`membership:${orgA.toUpperCase()}:${memberId}`),
      ).toBeNull();

      const changed = await request("PATCH", upperMember, owner, {
        role: "admin",
      });
      expect(changed.statusCode).toBe(200);
      expect(changed.json()).toEqual({ userId: memberId, role: "admin" });
      expect((await currentOrg(member)).json().role).toBe("admin");

      expect((await request("DELETE", upperMember, owner)).statusCode).toBe(
        204,
      );
      const next = await currentOrg(member);
      expect(next.statusCode).toBe(403);
      expect(next.json().code).toBe("error.organization.not_member");
    });
  });
});
