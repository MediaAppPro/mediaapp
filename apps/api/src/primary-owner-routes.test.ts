// Passing on the title of primary owner, and what is refused to and about them
// (#176). `primary-owner.test.ts` has what the database keeps by itself.
import { randomUUID } from "node:crypto";
import {
  type Cache,
  createAuth,
  deleteAccount,
  openSetup,
  syncMultiTenant,
  withOrgContext,
} from "@mediaapp/core/host";
import { accountRoutes } from "@mediaapp/shared";
import { sql } from "drizzle-orm";
import {
  TEST_KEY,
  TEST_ORIGIN,
  type TestDatabase,
  buildTestApp,
  cookiesFrom,
  createTestCache,
  createTestDatabase,
} from "./testing.ts";

const PASSWORD = "correct horse battery";
const ORIGIN = { origin: TEST_ORIGIN };
const ROUTE = "/api/organizations/current/primary-owner";
const MEMBERS = "/api/organizations/current/members";

describe("the primary owner, through the API", () => {
  let database: TestDatabase;
  let cache: Cache;

  const db = () => database.client.db;

  const primaryOwners = async (orgId: string): Promise<string[]> => {
    const { rows } = await withOrgContext(db(), orgId, (tx) =>
      tx.execute<{ user_id: string }>(
        sql`select user_id from core.membership where org_id = ${orgId} and primary_owner`,
      ),
    );
    return rows.map((row) => row.user_id);
  };

  let app: ReturnType<typeof buildTestApp>;
  let auth: ReturnType<typeof createAuth>;
  let orgId: string;
  /** The session cookie and id of each person, by their name. */
  const people: Record<string, { cookie: string; id: string }> = {};
  const cookie = (name: string) => people[name]?.cookie ?? "";
  const id = (name: string) => people[name]?.id ?? "";

  const request = (
    method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
    url: string,
    as: string,
    payload?: Record<string, unknown>,
    headers: Record<string, string> = ORIGIN,
  ) =>
    app.inject({
      method,
      url,
      headers: { ...headers, ...(as ? { cookie: cookie(as) } : {}) },
      ...(payload ? { payload } : {}),
    });

  const join = async (name: string, role: string) => {
    const invitation = await request(
      "POST",
      "/api/organizations/current/invitations",
      "first",
      { email: `${name}@example.com`, role },
    );
    const link = new URLSearchParams(
      new URL(invitation.json().link, "http://app").hash.slice(1),
    );
    const joined = await request("POST", "/api/invitations/accept", "", {
      org: link.get("org"),
      token: link.get("token"),
      name,
      password: PASSWORD,
    });
    const { rows } = await database.client.pool.query<{ id: string }>(
      "select id from auth.user where email = $1",
      [`${name}@example.com`],
    );
    people[name] = {
      cookie: cookiesFrom(joined.headers["set-cookie"]),
      id: rows[0]?.id ?? "",
    };
  };

  const history = async () => {
    const { rows } = await withOrgContext(db(), orgId, (tx) =>
      tx.execute<Record<string, unknown>>(
        sql`select actor_id, subject_type, subject_id, change from core.access_history
            where subject_type = 'organization' order by at`,
      ),
    );
    return rows;
  };

  beforeAll(async () => {
    database = await createTestDatabase();
    cache = await createTestCache();
    await syncMultiTenant(db(), true);
    auth = createAuth({
      db: db(),
      cache,
      encryptionKey: TEST_KEY,
      onCacheError: () => undefined,
      baseURL: TEST_ORIGIN,
    });
    app = buildTestApp(database.client, cache, { multiTenant: true, auth });
    const setup = await request("POST", "/api/setup", "", {
      token: await openSetup(db()),
      email: "first@example.com",
      name: "first",
      password: PASSWORD,
      organization: { name: "Alpha", slug: "alpha" },
    });
    people["first"] = {
      cookie: cookiesFrom(setup.headers["set-cookie"]),
      id: setup.json().userId,
    };
    orgId = setup.json().orgId;
    await join("second", "owner");
    await join("admin", "admin");
    await join("member", "member");
  });

  afterAll(async () => {
    await app?.close();
    cache?.disconnect();
    await database?.drop();
  });

  const flags = async (as: string) => {
    const response = await request(
      "GET",
      "/api/organizations/current/bootstrap",
      as,
    );
    return response.json().primaryOwner as unknown;
  };

  it("tells each person whether it is them, and everyone who it is", async () => {
    expect(await flags("first")).toBe(true);
    for (const name of ["second", "admin", "member"]) {
      expect(await flags(name)).toBe(false);
    }
    const { members } = accountRoutes.listMembers.schema.response[200].parse(
      (await request("GET", MEMBERS, "admin")).json(),
    );
    expect(
      members.filter((one) => one.primaryOwner).map((one) => one.userId),
    ).toEqual([id("first")]);
  });

  it("refuses to demote, remove or let go the primary owner", async () => {
    const person = `${MEMBERS}/${id("first")}`;
    for (const response of [
      await request("PATCH", person, "second", { role: "admin" }),
      await request("PATCH", person, "first", { role: "member" }),
      await request("DELETE", person, "second"),
      await request("DELETE", person, "first"),
    ]) {
      expect(response.statusCode).toBe(409);
      expect(response.json().code).toBe("error.organization.primary_owner");
    }
    // Who may not change them at all learns nothing more.
    for (const name of ["admin", "member"]) {
      const response = await request("DELETE", person, name);
      expect(response.statusCode).toBe(403);
    }
    expect(await primaryOwners(orgId)).toEqual([id("first")]);
  });

  it("refuses to delete the primary owner's account, and keeps all of it", async () => {
    const refused = deleteAccount(auth, id("first"));
    await expect(refused).rejects.toMatchObject({
      statusCode: 409,
      body: { code: "error.organization.primary_owner" },
    });
    // Still signed in, and able to sign in again.
    expect(await flags("first")).toBe(true);
    const { rows } = await db().execute(
      sql`select 1 from auth.account where user_id = ${id("first")}`,
    );
    expect(rows).toHaveLength(1);
  });

  it("is passed on by the primary owner only", async () => {
    for (const name of ["second", "admin", "member"]) {
      for (const target of [id("second"), id("member"), randomUUID()]) {
        const response = await request("PUT", ROUTE, name, {
          userId: target,
        });
        expect(response.statusCode).toBe(403);
        expect(response.json().code).toBe("error.permission.denied");
      }
    }
    expect(await primaryOwners(orgId)).toEqual([id("first")]);
    expect(await history()).toEqual([]);
  });

  it("is passed on to an owner of the organization only", async () => {
    for (const name of ["admin", "member"]) {
      const response = await request("PUT", ROUTE, "first", {
        userId: id(name),
      });
      expect(response.statusCode).toBe(409);
      expect(response.json().code).toBe("error.organization.owner_required");
    }
    const stranger = await request("PUT", ROUTE, "first", {
      userId: randomUUID(),
    });
    expect(stranger.statusCode).toBe(404);
    expect(stranger.json().code).toBe("error.organization.member_not_found");
    const more = await request("PUT", ROUTE, "first", {
      userId: id("second"),
      role: "owner",
    });
    expect(more.statusCode).toBe(400);
    const foreign = await request(
      "PUT",
      ROUTE,
      "first",
      { userId: id("second") },
      { origin: "http://evil.example" },
    );
    expect(foreign.json().code).toBe("error.request.origin_untrusted");
    // To themselves changes nothing, and is not history.
    const self = await request("PUT", ROUTE, "first", {
      userId: id("first"),
    });
    expect(self.statusCode).toBe(200);
    expect(await primaryOwners(orgId)).toEqual([id("first")]);
    expect(await history()).toEqual([]);
  });

  it("moves at once, with the access history, and frees the one before", async () => {
    const passed = await request("PUT", ROUTE, "first", {
      userId: id("second"),
    });
    expect(passed.statusCode).toBe(200);
    expect(passed.json()).toEqual({ userId: id("second") });
    expect(await primaryOwners(orgId)).toEqual([id("second")]);
    expect(await flags("first")).toBe(false);
    expect(await flags("second")).toBe(true);
    const change = {
      action: "primary_owner.changed",
      from: id("first"),
      to: id("second"),
    };
    expect(await history()).toEqual([
      {
        actor_id: id("first"),
        subject_type: "organization",
        subject_id: orgId,
        change,
      },
    ]);
    const listed = await request(
      "GET",
      "/api/organizations/current/access-history",
      "admin",
    );
    expect(listed.statusCode).toBe(200);
    expect(listed.json().entries).toContainEqual(
      expect.objectContaining({
        subjectType: "organization",
        workspaceNumber: null,
        change,
      }),
    );

    // An owner like any other now.
    const again = await request("PUT", ROUTE, "first", {
      userId: id("second"),
    });
    expect(again.statusCode).toBe(403);
    const left = await request("DELETE", `${MEMBERS}/${id("first")}`, "first");
    expect(left.statusCode).toBe(204);
    await deleteAccount(auth, id("first"));
    const { rows } = await db().execute(
      sql`select 1 from auth.user where id = ${id("first")}`,
    );
    expect(rows).toEqual([]);
  });

  it("leaves the only owner to the last-owner rule", async () => {
    const person = `${MEMBERS}/${id("second")}`;
    for (const response of [
      await request("PATCH", person, "second", { role: "admin" }),
      await request("DELETE", person, "second"),
    ]) {
      expect(response.statusCode).toBe(409);
      expect(response.json().code).toBe("error.organization.last_owner");
    }
  });
});
