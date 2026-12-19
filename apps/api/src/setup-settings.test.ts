// First-run setup starts the organization with the time zone and language
// the owner's browser offers (#105, PR 13). One the server does not know
// gives UTC or English, and setup goes on.
import {
  openSetup,
  readOrganizationSettings,
  startingSettings,
} from "@mediaapp/core/host";
import type { FastifyInstance } from "fastify";
import {
  TEST_ORIGIN,
  type TestDatabase,
  buildTestApp,
  createTestCache,
  createTestDatabase,
  freshAddress,
} from "./testing.ts";

const PASSWORD = "correct horse battery";

describe("startingSettings", () => {
  it("keeps what the settings route would keep", () => {
    expect(
      startingSettings({ timeZone: "asia/riyadh", defaultLanguage: "ar" }),
    ).toEqual({ timeZone: "Asia/Riyadh", defaultLanguage: "ar" });
  });

  it("falls back to UTC and English for what it would refuse, or for none", () => {
    expect(
      startingSettings({ timeZone: "+03:00", defaultLanguage: "fr" }),
    ).toEqual({ timeZone: "UTC", defaultLanguage: "en" });
    expect(startingSettings({})).toEqual({
      timeZone: "UTC",
      defaultLanguage: "en",
    });
  });
});

describe("setup with a time zone and language", () => {
  let database: TestDatabase;
  let app: FastifyInstance;

  /** Runs setup on a fresh install with `extra` in the body. */
  const setUp = async (extra: Record<string, unknown>) => {
    database = await createTestDatabase();
    app = buildTestApp(database.client, await createTestCache());
    const response = await app.inject({
      method: "POST",
      url: "/api/setup",
      headers: { origin: TEST_ORIGIN },
      remoteAddress: freshAddress(),
      payload: {
        token: await openSetup(database.client.db),
        email: "owner@example.com",
        name: "Owner",
        password: PASSWORD,
        organization: { name: "Alpha", slug: "alpha" },
        ...extra,
      },
    });
    expect(response.statusCode).toBe(201);
    return readOrganizationSettings(
      database.client.db,
      response.json().orgId as string,
    );
  };

  afterEach(async () => {
    await app.close();
    await database.drop();
  });

  it("stores both", async () => {
    expect(
      await setUp({ timeZone: "Asia/Riyadh", defaultLanguage: "ar" }),
    ).toEqual({ timeZone: "Asia/Riyadh", defaultLanguage: "ar" });
  });

  it("stores UTC for a time zone the server does not know, and goes on", async () => {
    expect(
      await setUp({ timeZone: "Mars/Olympus_Mons", defaultLanguage: "ar" }),
    ).toEqual({ timeZone: "UTC", defaultLanguage: "ar" });
  });

  it("stores UTC and English when neither is sent", async () => {
    expect(await setUp({})).toEqual({ timeZone: "UTC", defaultLanguage: "en" });
  });
});
