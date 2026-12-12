// First-run setup, sign-in and sign-out, the single organization while
// multi-tenancy is off, and sessions that survive a Valkey outage.
import {
  CLIENT_IP_HEADER,
  type Cache,
  RATE_LIMITS,
  isSetupOpen,
  openSetup,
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
  freshAddress,
  unreachableCache,
} from "./testing.ts";

const ORIGIN = { origin: TEST_ORIGIN };
const OWNER = {
  email: "Owner@Example.com",
  name: "Owner",
  password: "correct horse battery",
};

describe("first-run setup and sessions", () => {
  let database: TestDatabase;
  let cache: Cache;
  let app: FastifyInstance;
  let token: string;
  let cookie: string;

  beforeAll(async () => {
    database = await createTestDatabase();
    cache = await createTestCache();
    app = buildTestApp(database.client, cache);
    token = (await openSetup(database.client.db)) ?? "";
  });

  afterAll(async () => {
    await app.close();
    cache.disconnect();
    await database.drop();
  });

  const setup = (body: Record<string, unknown>) =>
    app.inject({
      method: "POST",
      url: "/api/setup",
      headers: ORIGIN,
      payload: {
        ...OWNER,
        organization: { name: "Newsroom", slug: "newsroom" },
        ...body,
      },
    });

  const current = (headers: Record<string, string>) =>
    app.inject({ method: "GET", url: "/api/organizations/current", headers });

  it("is open on a fresh install and makes a token", async () => {
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const response = await app.inject({ method: "GET", url: "/api/setup" });
    expect(response.json()).toEqual({ open: true });
  });

  it("stores only the hash of the setup token", async () => {
    const { rows } = await database.client.pool.query(
      "select setup_token_hash from core.instance",
    );
    expect(rows[0].setup_token_hash).toHaveLength(32);
    expect(rows[0].setup_token_hash.toString("utf8")).not.toContain(token);
  });

  it("replaces the token on every startup", async () => {
    const earlier = token;
    token = (await openSetup(database.client.db)) ?? "";
    expect(token).not.toBe(earlier);
    const response = await setup({ token: earlier });
    expect(response.statusCode).toBe(403);
    expect(response.json().code).toBe("error.setup.token_invalid");
  });

  it("refuses setup without a valid token, creating nothing", async () => {
    const response = await setup({ token: "not-the-token" });
    expect(response.statusCode).toBe(403);
    expect(response.json()).toEqual({
      code: "error.setup.token_invalid",
      params: {},
    });
    const { rows } = await database.client.pool.query(
      "select count(*)::int as n from auth.user",
    );
    expect(rows[0].n).toBe(0);
  });

  it("creates the owner and the organization, and signs the owner in", async () => {
    const response = await setup({ token });
    expect(response.statusCode).toBe(201);
    cookie = cookiesFrom(response.headers["set-cookie"]);
    expect(cookie).toContain("mediaapp.session_token=");

    const me = await current({ cookie });
    expect(me.statusCode).toBe(200);
    expect(me.json()).toEqual({
      orgId: response.json().orgId,
      role: "owner",
    });
    expect(await isSetupOpen(database.client.db)).toBe(false);
  });

  it("marks the owner's email verified and stores it in lower case", async () => {
    const { rows } = await database.client.pool.query(
      "select email, email_verified from auth.user",
    );
    expect(rows).toEqual([
      { email: "owner@example.com", email_verified: true },
    ]);
  });

  it("closes setup once an organization exists", async () => {
    expect(await openSetup(database.client.db)).toBeUndefined();
    const response = await setup({ token });
    expect(response.statusCode).toBe(409);
    expect(response.json().code).toBe("error.setup.completed");
  });

  it("refuses public sign-up", async () => {
    const response = await app.inject({
      method: "POST",
      url: "/api/auth/sign-up/email",
      headers: ORIGIN,
      payload: {
        email: "new@example.com",
        name: "New",
        password: "long enough pass",
      },
    });
    expect(response.statusCode).toBeGreaterThanOrEqual(400);
    const { rows } = await database.client.pool.query(
      "select count(*)::int as n from auth.user",
    );
    expect(rows[0].n).toBe(1);
  });

  it("signs in and out with email and password", async () => {
    const signIn = await app.inject({
      method: "POST",
      url: "/api/auth/sign-in/email",
      remoteAddress: freshAddress(),
      headers: ORIGIN,
      payload: { email: OWNER.email, password: OWNER.password },
    });
    expect(signIn.statusCode).toBe(200);
    const session = cookiesFrom(signIn.headers["set-cookie"]);

    // A fresh sign-in has no organization selected yet.
    const unselected = await current({ cookie: session });
    expect(unselected.json().code).toBe("error.organization.not_selected");

    const signOut = await app.inject({
      method: "POST",
      url: "/api/auth/sign-out",
      headers: { ...ORIGIN, cookie: session },
    });
    expect(signOut.statusCode).toBe(200);
    const after = await current({ cookie: session });
    expect(after.statusCode).toBe(401);
    expect(after.json().code).toBe("error.auth.unauthenticated");
  });

  it("rejects a wrong password", async () => {
    const response = await app.inject({
      method: "POST",
      url: "/api/auth/sign-in/email",
      remoteAddress: freshAddress(),
      headers: ORIGIN,
      payload: { email: OWNER.email, password: "wrong password" },
    });
    expect(response.statusCode).toBe(401);
  });

  describe("one organization while multi-tenancy is off", () => {
    it("refuses a second organization in the API", async () => {
      const response = await app.inject({
        method: "POST",
        url: "/api/organizations",
        headers: { ...ORIGIN, cookie },
        payload: { name: "Second", slug: "second" },
      });
      expect(response.statusCode).toBe(409);
      expect(response.json().code).toBe("error.organization.limit");
    });

    it("refuses a second organization in the database", async () => {
      const orgId = crypto.randomUUID();
      await expect(
        withOrgContext(database.client.db, orgId, (tx) =>
          tx.execute(
            sql`insert into core.organization (org_id, slug, name) values (${orgId}, 'second', 'Second')`,
          ),
        ),
      ).rejects.toThrow();
      const { rows } = await database.client.pool.query(
        "select organization_count from core.instance",
      );
      expect(rows[0].organization_count).toBe(1);
    });

    it("refuses to turn multi-tenancy off while two organizations exist", async () => {
      await syncMultiTenant(database.client.db, true);
      const multi = buildTestApp(database.client, cache, { multiTenant: true });
      const response = await multi.inject({
        method: "POST",
        url: "/api/organizations",
        headers: { ...ORIGIN, cookie },
        payload: { name: "Second", slug: "second" },
      });
      expect(response.statusCode).toBe(201);
      await multi.close();

      await expect(syncMultiTenant(database.client.db, false)).rejects.toThrow(
        "Multi-tenancy is off",
      );
    });
  });

  describe("sessions with Valkey as a cache", () => {
    const signIn = async (target: FastifyInstance) => {
      const response = await target.inject({
        method: "POST",
        url: "/api/auth/sign-in/email",
        remoteAddress: freshAddress(),
        headers: ORIGIN,
        payload: { email: OWNER.email, password: OWNER.password },
      });
      expect(response.statusCode).toBe(200);
      return cookiesFrom(response.headers["set-cookie"]);
    };

    const isSignedIn = async (target: FastifyInstance, session: string) => {
      const response = await target.inject({
        method: "GET",
        url: "/api/organizations",
        headers: { cookie: session },
      });
      return response.statusCode === 200;
    };

    it("keeps a session working while Valkey is down", async () => {
      const session = await signIn(app);
      const down = unreachableCache();
      const outage = buildTestApp(database.client, down);
      expect(await isSignedIn(outage, session)).toBe(true);
      await outage.close();
      down.disconnect();
    });

    it("keeps a session working after Valkey loses its data", async () => {
      const session = await signIn(app);
      // The cookie holds "<token>.<signature>"; Valkey keys sessions by token.
      const value = /mediaapp\.session_token=([^;]+)/.exec(session)?.[1] ?? "";
      const sessionToken = decodeURIComponent(value).split(".")[0] ?? "";
      expect(await cache.del(sessionToken)).toBe(1);
      expect(await isSignedIn(app, session)).toBe(true);
    });

    it("refuses to sign out while Valkey is down, and signs out once it is back", async () => {
      const session = await signIn(app);
      const down = unreachableCache();
      const outage = buildTestApp(database.client, down);
      const refused = await outage.inject({
        method: "POST",
        url: "/api/auth/sign-out",
        headers: { ...ORIGIN, cookie: session },
      });
      expect(refused.statusCode).toBe(503);
      expect(refused.json().code).toBe("error.service.unavailable");
      await outage.close();
      down.disconnect();

      expect(await isSignedIn(app, session)).toBe(true);
      const signOut = await app.inject({
        method: "POST",
        url: "/api/auth/sign-out",
        headers: { ...ORIGIN, cookie: session },
      });
      expect(signOut.statusCode).toBe(200);
      expect(await isSignedIn(app, session)).toBe(false);
    });
  });

  it("does not count reading the session against the limit", async () => {
    // The web app asks on every page load, and an office shares an address.
    const remoteAddress = freshAddress();
    const read = () =>
      app.inject({
        method: "GET",
        url: "/api/auth/get-session",
        remoteAddress,
      });
    for (let i = 0; i < RATE_LIMITS.max; i++) await read();
    expect((await read()).statusCode).toBe(200);
    // Other paths are still counted for the same address.
    const other = () =>
      app.inject({ method: "GET", url: "/api/auth/ok", remoteAddress });
    for (let i = 0; i < RATE_LIMITS.max; i++) await other();
    expect((await other()).statusCode).toBe(429);
  });

  describe("sign-in rate limiting", () => {
    const LIMIT = RATE_LIMITS.rules["/sign-in/*"].max;

    const attempt = (
      target: FastifyInstance,
      remoteAddress: string,
      password = "wrong password",
      headers: Record<string, string> = {},
    ) =>
      target.inject({
        method: "POST",
        url: "/api/auth/sign-in/email",
        remoteAddress,
        headers: { ...ORIGIN, ...headers },
        payload: { email: OWNER.email, password },
      });

    it("refuses repeated wrong passwords from one address", async () => {
      const address = freshAddress();
      for (let i = 0; i < LIMIT; i++) {
        expect((await attempt(app, address)).statusCode).toBe(401);
      }
      expect((await attempt(app, address)).statusCode).toBe(429);
      // The right password is refused too until the window ends.
      expect((await attempt(app, address, OWNER.password)).statusCode).toBe(
        429,
      );
      // Another address is counted on its own.
      expect(
        (await attempt(app, freshAddress(), OWNER.password)).statusCode,
      ).toBe(200);
    });

    it("ignores a client address the client claims for itself", async () => {
      const address = freshAddress();
      for (let i = 0; i < LIMIT; i++) {
        const response = await attempt(app, address, "wrong password", {
          [CLIENT_IP_HEADER]: freshAddress(),
          "x-forwarded-for": freshAddress(),
        });
        expect(response.statusCode).toBe(401);
      }
      expect((await attempt(app, address)).statusCode).toBe(429);
    });

    it("still limits attempts while Valkey is down", async () => {
      const down = unreachableCache();
      const outage = buildTestApp(database.client, down);
      const address = freshAddress();
      for (let i = 0; i < LIMIT; i++) {
        expect((await attempt(outage, address)).statusCode).toBe(401);
      }
      expect((await attempt(outage, address)).statusCode).toBe(429);
      await outage.close();
      down.disconnect();
    });
  });

  describe("client address behind a reverse proxy", () => {
    const LIMIT = RATE_LIMITS.rules["/sign-in/*"].max;

    const attempt = (
      target: FastifyInstance,
      remoteAddress: string,
      forwardedFor: string,
    ) =>
      target.inject({
        method: "POST",
        url: "/api/auth/sign-in/email",
        remoteAddress,
        headers: { ...ORIGIN, "x-forwarded-for": forwardedFor },
        payload: { email: OWNER.email, password: "wrong password" },
      });

    it("limits each client separately when the proxy is trusted", async () => {
      const proxy = freshAddress();
      const behindProxy = buildTestApp(
        database.client,
        cache,
        {},
        {
          trustProxy: [proxy],
        },
      );
      const client = freshAddress();
      for (let i = 0; i < LIMIT; i++) {
        expect((await attempt(behindProxy, proxy, client)).statusCode).toBe(
          401,
        );
      }
      expect((await attempt(behindProxy, proxy, client)).statusCode).toBe(429);
      // Another client behind the same proxy has its own count.
      expect(
        (await attempt(behindProxy, proxy, freshAddress())).statusCode,
      ).toBe(401);
      await behindProxy.close();
    });

    it("ignores a forged X-Forwarded-For when no proxy is trusted", async () => {
      const address = freshAddress();
      for (let i = 0; i < LIMIT; i++) {
        expect((await attempt(app, address, freshAddress())).statusCode).toBe(
          401,
        );
      }
      expect((await attempt(app, address, freshAddress())).statusCode).toBe(
        429,
      );
    });

    it("ignores X-Forwarded-For from an address that is not the proxy", async () => {
      const behindProxy = buildTestApp(
        database.client,
        cache,
        {},
        {
          trustProxy: [freshAddress()],
        },
      );
      const direct = freshAddress();
      for (let i = 0; i < LIMIT; i++) {
        expect(
          (await attempt(behindProxy, direct, freshAddress())).statusCode,
        ).toBe(401);
      }
      expect(
        (await attempt(behindProxy, direct, freshAddress())).statusCode,
      ).toBe(429);
      await behindProxy.close();
    });
  });
});
