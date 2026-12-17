// The organization's time zone and default language (#105, "Organization
// settings"): every member reads them, owners and admins change them, and
// one organization never sees or changes another's.
import { randomUUID } from "node:crypto";
import {
  openSetup,
  readOrganizationSettings,
  syncMultiTenant,
  timeZoneName,
  updateOrganizationSettings,
  withOrgContext,
} from "@mediaapp/core/host";
import { organizationSettingsRoutes } from "@mediaapp/shared";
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
} from "./testing.ts";

const ORIGIN = { origin: TEST_ORIGIN };
const PASSWORD = "correct horse battery";
const { getOrganizationSettings: read, updateOrganizationSettings: update } =
  organizationSettingsRoutes;

describe("timeZoneName", () => {
  it("keeps an IANA name the runtime lists as it is", () => {
    for (const name of [
      "UTC",
      "Asia/Riyadh",
      "America/New_York",
      "America/Port-au-Prince",
      "Etc/GMT+5",
    ]) {
      expect({ name, kept: timeZoneName(name) }).toEqual({ name, kept: name });
    }
  });

  it("accepts either name of a zone, and fixes the case", () => {
    const kolkata = ["Asia/Kolkata", "Asia/Calcutta"];
    const kyiv = ["Europe/Kyiv", "Europe/Kiev"];
    // Bun lists one name, Node.js the other.
    const cases: [string, readonly string[]][] = [
      ["Asia/Kolkata", kolkata],
      ["Asia/Calcutta", kolkata],
      ["Asia/KOLKATA", kolkata],
      ["Europe/Kyiv", kyiv],
      ["Europe/Kiev", kyiv],
      ["US/EASTERN", ["US/Eastern", "America/New_York"]],
    ];
    for (const [name, names] of cases) {
      expect({
        name,
        listed: names.includes(timeZoneName(name) ?? ""),
      }).toEqual({ name, listed: true });
    }
    expect(timeZoneName("asia/riyadh")).toBe("Asia/Riyadh");
    expect(timeZoneName("Asia/RIYADH")).toBe("Asia/Riyadh");
    expect(timeZoneName("utc")).toBe("UTC");
  });

  it("refuses offsets and unknown names", () => {
    for (const name of [
      "",
      "+03:00",
      "-05:00",
      "Mars/Olympus_Mons",
      "Asia/Riyadh ",
      "Asia/" + "R".repeat(80),
    ]) {
      expect({ name, kept: timeZoneName(name) }).toEqual({
        name,
        kept: undefined,
      });
    }
  });
});

describe("organization settings", () => {
  let database: TestDatabase;
  let app: FastifyInstance;
  let orgId: string;
  let owner: string;
  let admin: string;
  let member: string;

  const db = () => database.client.db;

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

  const get = (cookie: string) => send(read.method, read.url, { cookie });
  const patch = (cookie: string, payload: unknown) =>
    send(update.method, update.url, { ...ORIGIN, cookie }, payload);

  /** Invites `email` with `role` and accepts it as a new account. */
  const join = async (email: string, role: "admin" | "member") => {
    const invitation = await send(
      "POST",
      "/api/organizations/current/invitations",
      { ...ORIGIN, cookie: owner },
      { email, role },
    );
    const link = new URLSearchParams(
      new URL(invitation.json().link, "http://app").hash.slice(1),
    );
    const joined = await send("POST", "/api/invitations/accept", ORIGIN, {
      org: link.get("org"),
      token: link.get("token"),
      name: email,
      password: PASSWORD,
    });
    expect(joined.statusCode).toBe(201);
    return cookiesFrom(joined.headers["set-cookie"]);
  };

  beforeAll(async () => {
    database = await createTestDatabase();
    app = buildTestApp(database.client, await createTestCache());
    const setup = await send("POST", "/api/setup", ORIGIN, {
      token: await openSetup(db()),
      email: "owner@example.com",
      name: "Owner",
      password: PASSWORD,
      organization: { name: "Alpha", slug: "alpha" },
    });
    owner = cookiesFrom(setup.headers["set-cookie"]);
    orgId = setup.json().orgId;
    admin = await join("admin@example.com", "admin");
    member = await join("member@example.com", "member");
  });

  afterAll(async () => {
    await app.close();
    await database.drop();
  });

  it("starts a new organization at UTC and English", async () => {
    const response = await get(owner);
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ timeZone: "UTC", defaultLanguage: "en" });
  });

  it("lets every member read them, and needs a session", async () => {
    for (const cookie of [admin, member]) {
      const response = await get(cookie);
      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual(
        await readOrganizationSettings(db(), orgId),
      );
    }
    expect((await send(read.method, read.url, {})).statusCode).toBe(401);
  });

  it("lets owners and admins change them, each field only when sent", async () => {
    let response = await patch(owner, { timeZone: "Asia/Riyadh" });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      timeZone: "Asia/Riyadh",
      defaultLanguage: "en",
    });

    response = await patch(admin, { defaultLanguage: "ar" });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      timeZone: "Asia/Riyadh",
      defaultLanguage: "ar",
    });

    // A name in the wrong case is kept in the zone's own.
    response = await patch(admin, { timeZone: "asia/riyadh" });
    expect(response.json()).toMatchObject({ timeZone: "Asia/Riyadh" });

    response = await patch(admin, {});
    expect(response.json()).toEqual({
      timeZone: "Asia/Riyadh",
      defaultLanguage: "ar",
    });
    expect((await get(member)).json()).toEqual({
      timeZone: "Asia/Riyadh",
      defaultLanguage: "ar",
    });
  });

  it("refuses a member, and a request from an untrusted origin", async () => {
    const before = await readOrganizationSettings(db(), orgId);
    const refused = await patch(member, { timeZone: "Europe/Paris" });
    expect(refused.statusCode).toBe(403);
    expect(refused.json().code).toBe("error.permission.denied");

    const foreign = await send(
      update.method,
      update.url,
      { origin: "https://evil.example.com", cookie: owner },
      { timeZone: "Europe/Paris" },
    );
    expect(foreign.statusCode).toBe(403);
    expect(await readOrganizationSettings(db(), orgId)).toEqual(before);
  });

  it("refuses an unknown time zone and a language the app does not ship", async () => {
    const before = await readOrganizationSettings(db(), orgId);
    for (const timeZone of ["Mars/Olympus_Mons", "+03:00", "Asia/Riyadh "]) {
      const response = await patch(owner, { timeZone });
      expect(response.statusCode).toBe(400);
      expect(response.json()).toEqual({
        code: "error.organization.time_zone_invalid",
        params: {},
      });
    }

    const tooLong = await patch(owner, { timeZone: "A".repeat(65) });
    expect(tooLong.statusCode).toBe(400);
    expect(tooLong.json().code).toBe("error.request.invalid");

    const language = await patch(owner, { defaultLanguage: "fr" });
    expect(language.statusCode).toBe(400);
    expect(language.json()).toEqual({
      code: "error.request.invalid",
      params: {
        issues: [
          {
            in: "body",
            field: "defaultLanguage",
            code: "invalid_value",
            allowed: ["en", "ar"],
          },
        ],
      },
    });

    const unknown = await patch(owner, { name: "Beta" });
    expect(unknown.statusCode).toBe(400);
    expect(unknown.json().code).toBe("error.request.invalid");

    // Core refuses them as well, whoever calls it.
    await expect(
      updateOrganizationSettings(db(), orgId, { timeZone: "Nowhere/Town" }),
    ).rejects.toMatchObject({ code: "error.organization.time_zone_invalid" });
    await expect(
      updateOrganizationSettings(db(), orgId, {
        defaultLanguage: "fr" as "en",
      }),
    ).rejects.toMatchObject({ code: "error.organization.language_invalid" });
    expect(await readOrganizationSettings(db(), orgId)).toEqual(before);
  });

  it("keeps each organization's settings to itself", async () => {
    await syncMultiTenant(db(), true);
    const other = randomUUID();
    await withOrgContext(db(), other, (tx) =>
      tx.execute(
        sql`insert into core.organization (org_id, slug, name) values (${other}, 'beta', 'Beta')`,
      ),
    );
    await updateOrganizationSettings(db(), other, {
      timeZone: "America/New_York",
      defaultLanguage: "en",
    });
    const mine = await readOrganizationSettings(db(), orgId);

    // From inside the other organization, this one's row is neither seen
    // nor changed.
    const { seen, changed } = await withOrgContext(db(), other, async (tx) => {
      const seen = await tx.execute(
        sql`select time_zone from core.organization where org_id = ${orgId}`,
      );
      const changed = await tx.execute(
        sql`update core.organization set time_zone = 'Europe/Paris', default_language = 'en' where org_id = ${orgId}`,
      );
      return { seen: seen.rows.length, changed: changed.rowCount };
    });
    expect({ seen, changed }).toEqual({ seen: 0, changed: 0 });
    expect(await readOrganizationSettings(db(), orgId)).toEqual(mine);
    expect(await readOrganizationSettings(db(), other)).toEqual({
      timeZone: "America/New_York",
      defaultLanguage: "en",
    });
  });
});
