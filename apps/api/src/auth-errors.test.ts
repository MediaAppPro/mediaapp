// Better Auth's responses carry our codes, never its English text (#21).
import { openSetup } from "@mediaapp/core/host";
import { sessionRoutes } from "@mediaapp/shared";
import type { FastifyInstance } from "fastify";
import {
  AUTH_ERROR_CODES,
  AUTH_FALLBACK_CODE,
  cleanAuthSuccess,
  translateAuthError,
} from "./auth-errors.ts";
import {
  TEST_ORIGIN,
  type TestDatabase,
  buildTestApp,
  cookiesFrom,
  createTestCache,
  createTestDatabase,
  freshAddress,
} from "./testing.ts";

const PASSWORD = "correct horse battery";
const ORIGIN = { origin: TEST_ORIGIN };
const body = (code: string) =>
  JSON.stringify({ message: "Some English text", code });

describe("translateAuthError", () => {
  it("maps every listed Better Auth code and keeps the status", () => {
    for (const [theirs, ours] of Object.entries(AUTH_ERROR_CODES)) {
      expect(translateAuthError(400, body(theirs), null)).toEqual({
        status: 400,
        body: { code: ours, params: {} },
      });
    }
  });

  it("uses only our code format", () => {
    for (const ours of Object.values(AUTH_ERROR_CODES)) {
      expect(ours).toMatch(/^error\.[a-z]+\.[a-z_]+$/);
    }
  });

  it("falls back for an unmapped code and names it for the log", () => {
    expect(translateAuthError(400, body("SOMETHING_NEW"), null)).toEqual({
      status: 400,
      body: { code: AUTH_FALLBACK_CODE, params: {} },
      unmapped: "SOMETHING_NEW",
    });
    expect(translateAuthError(500, null, null)).toMatchObject({
      status: 500,
      body: { code: AUTH_FALLBACK_CODE },
      unmapped: "status 500",
    });
  });

  it("passes through codes core sets itself", () => {
    expect(
      translateAuthError(503, body("error.service.unavailable"), null),
    ).toEqual({
      status: 503,
      body: { code: "error.service.unavailable", params: {} },
    });
  });

  it("maps an empty 404 and 401", () => {
    expect(translateAuthError(404, null, null).body.code).toBe(
      "error.route.not_found",
    );
    expect(translateAuthError(401, "", null).body.code).toBe(
      "error.auth.unauthenticated",
    );
  });

  it("gives the seconds to wait when rate limited", () => {
    const limited = JSON.stringify({ message: "Too many requests." });
    expect(translateAuthError(429, limited, "42").body).toEqual({
      code: "error.auth.rate_limited",
      params: { retryAfter: 42 },
    });
    expect(translateAuthError(429, limited, null).body.params).toEqual({
      retryAfter: 60,
    });
  });
});

describe("cleanAuthSuccess", () => {
  it("drops messages and session tokens", () => {
    expect(
      cleanAuthSuccess({ status: true, message: "Email sent", token: "t" }),
    ).toEqual({ status: true });
    expect(
      cleanAuthSuccess({ session: { id: "s", token: "t" }, user: { id: "u" } }),
    ).toEqual({ session: { id: "s" }, user: { id: "u" } });
    expect(cleanAuthSuccess([{ id: "a", token: "t" }])).toEqual([{ id: "a" }]);
    expect(cleanAuthSuccess(null)).toBeNull();
  });
});

describe("/api/auth responses", () => {
  let database: TestDatabase;
  let app: FastifyInstance;
  let cookie: string;

  const send = (
    method: "GET" | "POST",
    url: string,
    {
      headers = ORIGIN,
      payload,
      remoteAddress = freshAddress(),
    }: {
      headers?: Record<string, string>;
      payload?: Record<string, unknown>;
      remoteAddress?: string;
    } = {},
  ) =>
    app.inject({
      method,
      url,
      headers,
      remoteAddress,
      ...(payload ? { payload } : {}),
    });

  /** Our format, and none of Better Auth's own fields. */
  const expectCode = (
    response: Awaited<ReturnType<typeof send>>,
    status: number,
    code: string,
  ) => {
    expect(response.statusCode).toBe(status);
    expect(response.json()).toEqual({ code, params: expect.any(Object) });
  };

  beforeAll(async () => {
    database = await createTestDatabase();
    app = buildTestApp(database.client, await createTestCache());
    const setup = await send("POST", "/api/setup", {
      payload: {
        token: await openSetup(database.client.db),
        email: "owner@example.com",
        name: "Owner",
        password: PASSWORD,
        organization: { name: "Alpha", slug: "alpha" },
      },
    });
    cookie = cookiesFrom(setup.headers["set-cookie"]);
  });

  afterAll(async () => {
    await app.close();
    await database.drop();
  });

  it("wrong email or password", async () => {
    const response = await send("POST", "/api/auth/sign-in/email", {
      payload: { email: "owner@example.com", password: "wrong password!" },
    });
    expectCode(response, 401, "error.auth.invalid_credentials");
  });

  it("a malformed request", async () => {
    const response = await send("POST", "/api/auth/sign-in/email", {
      payload: { email: "owner@example.com" },
    });
    expectCode(response, 400, "error.request.invalid");
  });

  it("an untrusted origin", async () => {
    const response = await send("POST", "/api/auth/sign-in/email", {
      headers: { origin: "http://evil.example" },
      payload: { email: "owner@example.com", password: PASSWORD },
    });
    expectCode(response, 403, "error.request.origin_untrusted");
  });

  it("a refused sign-up", async () => {
    const response = await send("POST", "/api/auth/sign-up/email", {
      payload: { email: "new@example.com", password: PASSWORD, name: "New" },
    });
    expectCode(response, 400, "error.auth.sign_up_disabled");
  });

  it("no session", async () => {
    expectCode(
      await send("GET", "/api/auth/list-sessions", { headers: {} }),
      401,
      "error.auth.unauthenticated",
    );
  });

  it("a wrong or too short password when changing it", async () => {
    const headers = { ...ORIGIN, cookie };
    expectCode(
      await send("POST", "/api/auth/change-password", {
        headers,
        payload: {
          currentPassword: "wrong password!",
          newPassword: "another good password",
        },
      }),
      400,
      "error.auth.invalid_password",
    );
    expectCode(
      await send("POST", "/api/auth/change-password", {
        headers,
        payload: { currentPassword: PASSWORD, newPassword: "short" },
      }),
      400,
      "error.auth.password_too_short",
    );
  });

  it("an invalid email link", async () => {
    expectCode(
      await send("POST", "/api/auth/reset-password", {
        payload: { token: "nope", newPassword: "another good password" },
      }),
      400,
      "error.auth.invalid_token",
    );
    expectCode(
      await send("GET", "/api/auth/verify-email?token=nope", { headers: {} }),
      401,
      "error.auth.invalid_token",
    );
  });

  it("features that are off", async () => {
    expectCode(
      await send("POST", "/api/auth/request-password-reset", {
        payload: { email: "owner@example.com" },
      }),
      400,
      "error.auth.password_reset_disabled",
    );
    expectCode(
      await send("POST", "/api/auth/change-email", {
        headers: { ...ORIGIN, cookie },
        payload: { newEmail: "other@example.com" },
      }),
      400,
      "error.auth.email_change_disabled",
    );
  });

  it("changing a name through Better Auth, which is blocked", async () => {
    const headers = { ...ORIGIN, cookie };
    for (const name of ["Someone else", "", "x".repeat(10_000)]) {
      expectCode(
        await send("POST", "/api/auth/update-user", {
          headers,
          payload: { name },
        }),
        404,
        "error.route.not_found",
      );
    }
    const session = await send("GET", "/api/auth/get-session", { headers });
    expect(session.json().user.name).toBe("Owner");
  });

  it("an unknown route, under /api/auth and elsewhere", async () => {
    expectCode(
      await send("GET", "/api/auth/nothing-here", { headers: {} }),
      404,
      "error.route.not_found",
    );
    expectCode(
      await send("GET", "/api/nothing-here", { headers: {} }),
      404,
      "error.route.not_found",
    );
  });

  it("rate limiting, with the seconds to wait", async () => {
    const remoteAddress = freshAddress();
    let response;
    for (let attempt = 0; attempt < 6; attempt++) {
      response = await send("POST", "/api/auth/sign-in/email", {
        remoteAddress,
        payload: { email: "owner@example.com", password: "wrong password!" },
      });
    }
    expect(response?.statusCode).toBe(429);
    expect(response?.json()).toEqual({
      code: "error.auth.rate_limited",
      params: { retryAfter: expect.any(Number) },
    });
    expect(Number(response?.headers["retry-after"])).toBeGreaterThan(0);
  });

  it("success responses carry no token and no text", async () => {
    const signIn = await send("POST", "/api/auth/sign-in/email", {
      payload: { email: "owner@example.com", password: PASSWORD },
    });
    expect(signIn.statusCode).toBe(200);
    expect(signIn.json()).not.toHaveProperty("token");
    expect(signIn.json().user.email).toBe("owner@example.com");
    // The session still arrives as a cookie.
    expect(cookiesFrom(signIn.headers["set-cookie"])).toContain("session");

    const session = await send("GET", "/api/auth/get-session", {
      headers: { cookie },
    });
    expect(session.json().session).not.toHaveProperty("token");
    expect(session.json().user.email).toBe("owner@example.com");

    const sessions = await send("GET", "/api/auth/list-sessions", {
      headers: { cookie },
    });
    expect(sessions.statusCode).toBe(200);
    for (const listed of sessions.json()) {
      expect(listed).not.toHaveProperty("token");
    }
  });

  it("answers the session routes the way the web app reads them", async () => {
    // The schemas in `packages/shared` are what the web app checks these
    // answers against; this keeps them in step with Better Auth.
    const { currentSession, signIn, signOut } = sessionRoutes;
    const none = await send(currentSession.method, currentSession.url, {
      headers: {},
    });
    expect(none.statusCode).toBe(200);
    expect(currentSession.schema.response[200].parse(none.json())).toBeNull();

    const signedIn = await send(signIn.method, signIn.url, {
      payload: signIn.schema.body.parse({
        email: " Owner@Example.com ",
        password: PASSWORD,
      }),
    });
    expect(signedIn.statusCode).toBe(200);
    const { user } = signIn.schema.response[200].parse(signedIn.json());
    expect(user.email).toBe("owner@example.com");
    const fresh = cookiesFrom(signedIn.headers["set-cookie"]);

    const current = await send(currentSession.method, currentSession.url, {
      headers: { cookie: fresh },
    });
    expect(currentSession.schema.response[200].parse(current.json())).toEqual({
      user,
    });

    const out = await send(signOut.method, signOut.url, {
      headers: { cookie: fresh, ...ORIGIN },
    });
    expect(out.statusCode).toBe(200);
    expect(signOut.schema.response[200].parse(out.json())).toEqual({
      success: true,
    });
    const after = await send(currentSession.method, currentSession.url, {
      headers: { cookie: fresh },
    });
    expect(after.json()).toBeNull();
  });
});
