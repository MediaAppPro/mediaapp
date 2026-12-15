// The profile (#50): the name through a checked core route, and the
// language and colour scheme saved to the account.
import { openSetup } from "@mediaapp/core/host";
import { profileRoutes, sessionRoutes } from "@mediaapp/shared";
import type { FastifyInstance } from "fastify";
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
const { getProfile, updateProfile } = profileRoutes;

describe("the profile", () => {
  let database: TestDatabase;
  let app: FastifyInstance;
  let cookie: string;

  const send = (
    method: "GET" | "PATCH" | "POST",
    url: string,
    headers: Record<string, string>,
    payload?: unknown,
  ) =>
    app.inject({
      method,
      url,
      headers,
      remoteAddress: freshAddress(),
      ...(payload === undefined ? {} : { payload: payload as object }),
    });

  const patch = (
    payload: unknown,
    headers: Record<string, string> = { ...ORIGIN, cookie },
  ) => send(updateProfile.method, updateProfile.url, headers, payload);

  const session = async () => {
    const response = await send("GET", "/api/auth/get-session", { cookie });
    return sessionRoutes.currentSession.schema.response[200].parse(
      response.json(),
    )?.user;
  };

  beforeAll(async () => {
    database = await createTestDatabase();
    app = buildTestApp(database.client, await createTestCache());
    const setup = await send("POST", "/api/setup", ORIGIN, {
      token: await openSetup(database.client.db),
      email: "owner@example.com",
      name: "Owner",
      password: PASSWORD,
      organization: { name: "Alpha", slug: "alpha" },
    });
    cookie = cookiesFrom(setup.headers["set-cookie"]);
  });

  afterAll(async () => {
    await app.close();
    await database.drop();
  });

  it("needs a session", async () => {
    for (const response of [
      await send(getProfile.method, getProfile.url, {}),
      await patch({ name: "Someone" }, ORIGIN),
    ]) {
      expect(response.statusCode).toBe(401);
      expect(response.json().code).toBe("error.auth.unauthenticated");
    }
  });

  it("starts with no language and no colour scheme chosen", async () => {
    const response = await send(getProfile.method, getProfile.url, { cookie });
    expect(response.statusCode).toBe(200);
    expect(getProfile.schema.response[200].parse(response.json())).toEqual({
      name: "Owner",
      email: "owner@example.com",
      locale: null,
      colorScheme: null,
    });
    expect(await session()).toMatchObject({ locale: null, colorScheme: null });
  });

  it("changes the name, trimmed, and the session carries it", async () => {
    const response = await patch({ name: "  Sara Karimi  " });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ name: "Sara Karimi" });
    expect((await session())?.name).toBe("Sara Karimi");

    const longest = "x".repeat(100);
    expect((await patch({ name: longest })).json().name).toBe(longest);
  });

  it("refuses a blank or too long name with a code, and keeps the name", async () => {
    await patch({ name: "Sara" });
    const refusals = [
      ["", { code: "too_short", minimum: 1 }],
      ["    ", { code: "too_short", minimum: 1 }],
      ["x".repeat(101), { code: "too_long", maximum: 100 }],
    ] as const;
    for (const [name, issue] of refusals) {
      const response = await patch({ name });
      expect(response.statusCode).toBe(400);
      expect(response.json()).toEqual({
        code: "error.request.invalid",
        params: { issues: [{ in: "body", field: "name", ...issue }] },
      });
    }
    expect((await session())?.name).toBe("Sara");
  });

  it("saves the language and colour scheme, and the session carries them", async () => {
    const response = await patch({ locale: "ar", colorScheme: "dark" });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      locale: "ar",
      colorScheme: "dark",
    });
    expect(await session()).toMatchObject({
      locale: "ar",
      colorScheme: "dark",
    });

    // A field that is not sent is kept.
    await patch({ colorScheme: "system" });
    const read = await send(getProfile.method, getProfile.url, { cookie });
    expect(read.json()).toMatchObject({ locale: "ar", colorScheme: "system" });
  });

  it("refuses values it does not know, and fields it does not change", async () => {
    const response = await patch({
      locale: "fr",
      colorScheme: "blue",
      email: "other@example.com",
    });
    expect(response.statusCode).toBe(400);
    expect(response.json().params.issues).toEqual([
      {
        in: "body",
        field: "locale",
        code: "invalid_value",
        allowed: ["en", "ar"],
      },
      {
        in: "body",
        field: "colorScheme",
        code: "invalid_value",
        allowed: ["system", "light", "dark"],
      },
      { in: "body", field: "email", code: "unknown_field" },
    ]);
  });

  it("refuses a change from a page on another origin", async () => {
    const response = await patch(
      { name: "Mallory" },
      { origin: "https://evil.example", cookie },
    );
    expect(response.statusCode).toBe(403);
    expect(response.json().code).toBe("error.request.origin_untrusted");
  });

  it("keeps Better Auth's own route closed to the new fields", async () => {
    const response = await send(
      "POST",
      "/api/auth/update-user",
      { ...ORIGIN, cookie },
      { locale: "en", colorScheme: "light" },
    );
    expect(response.statusCode).toBe(404);
    expect(response.json().code).toBe("error.route.not_found");
  });
});
