// The teams routes and the `teams` capability (#103, step 3): who may do
// what, the access history and the `teams.*` events every change writes,
// the member cap, archived teams, and the notification to owners and admins
// when a team loses its last lead, also when the lead leaves the
// organization.
import {
  type Cache,
  type RuntimeLogger,
  createModuleContext,
  defineModule,
  openSetup,
  syncMultiTenant,
  withOrgContext,
} from "@mediaapp/core/host";
import type { Teams } from "@mediaapp/shared";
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

const PASSWORD = "correct horse battery";

const quietLog: RuntimeLogger = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
  child: () => quietLog,
};

/** A module that reads teams through the capability. */
const watcher = defineModule({ id: "watcher" });

type Method = "GET" | "POST" | "PATCH" | "DELETE";

const code = (value: string, params: Record<string, unknown> = {}) =>
  JSON.stringify({ code: value, params });

describe("teams", () => {
  let database: TestDatabase;
  let cache: Cache;
  let app: FastifyInstance;
  let orgId: string;
  const cookies: Record<string, string> = {};
  const ids: Record<string, string> = {};

  const db = () => database.client.db;

  const call = (
    who: string,
    method: Method,
    url: string,
    payload?: Record<string, unknown>,
  ) =>
    app.inject({
      method,
      url,
      headers: { origin: TEST_ORIGIN, cookie: cookies[who] ?? "" },
      ...(payload === undefined ? {} : { payload }),
    });

  /** The rows of `query`, read acting for the whole organization. */
  const asCore = <T extends Record<string, unknown>>(
    query: ReturnType<typeof sql>,
  ) =>
    withOrgContext(db(), orgId, async (tx) => {
      await tx.execute(sql`select set_config('app.whole_org', 'on', true)`);
      return (await tx.execute<T>(query)).rows;
    });

  /** The events of the team in the outbox, oldest first. */
  const eventsOf = (teamId: string) =>
    asCore<{ name: string; payload: Record<string, unknown> }>(
      sql`select name, body->'payload' as payload from core.outbox
           where kind = 'event' and body->'payload'->>'teamId' = ${teamId}
           order by created_at, id`,
    );

  /** The no-lead notifications for the team in the outbox. */
  const noLeadFor = (teamId: string) =>
    asCore<{ to: string[]; actor: string | null }>(
      sql`select body->'data'->'to' as to, body->'data'->>'actorId' as actor
            from core.outbox
           where kind = 'job' and body->'data'->>'type' = 'core.team_no_lead'
             and body->'data'->'params'->>'teamId' = ${teamId}`,
    );

  const historyOf = async (who: string, teamId: string) => {
    const response = await call(who, "GET", `/api/teams/${teamId}/history`);
    expect(response.statusCode).toBe(200);
    return (
      response.json().entries as {
        actorId: string | null;
        change: { action: string } & Record<string, unknown>;
      }[]
    ).map(({ actorId, change }) => ({ actorId, ...change }));
  };

  const invite = async (name: string, role: "admin" | "member" = "member") => {
    const created = await call(
      "Owner",
      "POST",
      "/api/organizations/current/invitations",
      {
        email: `${name.toLowerCase()}@example.com`,
        role,
      },
    );
    expect(created.statusCode).toBe(201);
    const link = new URLSearchParams(
      new URL(created.json().link, "http://app").hash.slice(1),
    );
    const joined = await app.inject({
      method: "POST",
      url: "/api/invitations/accept",
      headers: { origin: TEST_ORIGIN },
      payload: {
        org: link.get("org"),
        token: link.get("token"),
        name,
        password: PASSWORD,
      },
    });
    expect(joined.statusCode).toBe(201);
    cookies[name] = cookiesFrom(joined.headers["set-cookie"]);
    const session = await app.inject({
      method: "GET",
      url: "/api/auth/get-session",
      headers: { cookie: cookies[name] },
    });
    ids[name] = session.json().user.id as string;
  };

  let teams = 0;
  /** A new team made by the owner, with `lead` as its lead and `members`. */
  const newTeam = async (lead?: string, members: string[] = []) => {
    teams += 1;
    const created = await call("Owner", "POST", "/api/teams", {
      name: `Team ${teams}`,
    });
    expect(created.statusCode).toBe(201);
    const teamId = created.json().team.id as string;
    const everyone = [...(lead ? [lead] : []), ...members];
    if (everyone.length > 0) {
      const added = await call(
        "Owner",
        "POST",
        `/api/teams/${teamId}/members`,
        {
          userIds: everyone.map((name) => ids[name]),
        },
      );
      expect(added.statusCode).toBe(200);
    }
    if (lead) {
      const flagged = await call(
        "Owner",
        "PATCH",
        `/api/teams/${teamId}/members/${ids[lead]}`,
        { isLead: true },
      );
      expect(flagged.statusCode).toBe(200);
    }
    return teamId;
  };

  beforeAll(async () => {
    database = await createTestDatabase();
    cache = await createTestCache();
    await syncMultiTenant(db(), true);
    app = buildTestApp(database.client, cache, { multiTenant: true }, {}, [
      watcher,
    ]);
    const setup = await app.inject({
      method: "POST",
      url: "/api/setup",
      headers: { origin: TEST_ORIGIN },
      payload: {
        token: await openSetup(db()),
        email: "owner@example.com",
        name: "Owner",
        password: PASSWORD,
        organization: { name: "Alpha", slug: "alpha" },
      },
    });
    expect(setup.statusCode).toBe(201);
    cookies["Owner"] = cookiesFrom(setup.headers["set-cookie"]);
    orgId = setup.json().orgId;
    ids["Owner"] = setup.json().userId;
    await invite("Admin", "admin");
    for (const name of ["Lead", "Second", "Plain", "Other"]) await invite(name);
  });

  afterAll(async () => {
    await app.close();
    await cache.quit();
    await database.drop();
  });

  it("lets owners and admins create and change teams, and every member read them", async () => {
    const created = await call("Admin", "POST", "/api/teams", {
      name: "  Editors ",
      description: "The desk",
    });
    expect(created.statusCode).toBe(201);
    const { team } = created.json();
    expect(team).toMatchObject({ name: "Editors", description: "The desk" });

    expect(
      (await call("Plain", "POST", "/api/teams", { name: "Mine" })).body,
    ).toBe(code("error.permission.denied"));
    const taken = await call("Owner", "POST", "/api/teams", {
      name: "EDITORS",
    });
    expect(taken.statusCode).toBe(409);
    expect(taken.body).toBe(code("error.team.name_taken"));

    const renamed = await call("Owner", "PATCH", `/api/teams/${team.id}`, {
      name: "News desk",
      description: null,
    });
    expect(renamed.statusCode).toBe(200);
    expect(renamed.json().team).toMatchObject({
      name: "News desk",
      description: null,
    });
    expect(
      (await call("Plain", "PATCH", `/api/teams/${team.id}`, { name: "X" }))
        .body,
    ).toBe(code("error.permission.denied"));

    const read = await call("Plain", "GET", `/api/teams/${team.id}`);
    expect(read.statusCode).toBe(200);
    expect(read.json()).toMatchObject({
      canManage: false,
      canChangeMembers: false,
      canReadHistory: false,
      members: [],
    });
    const listed = await call("Plain", "GET", "/api/teams?name=news");
    expect(listed.json().teams).toEqual([
      expect.objectContaining({ id: team.id, leadIds: [], memberCount: 0 }),
    ]);
    expect(
      (await call("Plain", "GET", `/api/teams/${ids["Plain"]}`)).statusCode,
    ).toBe(404);

    // Changes made in one request share their time, so their order is not
    // fixed: compare them as sets.
    const history = await historyOf("Admin", team.id);
    expect(history).toHaveLength(3);
    expect(history).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ action: "team.description_changed" }),
        {
          actorId: ids["Owner"],
          action: "team.renamed",
          from: "Editors",
          to: "News desk",
        },
        { actorId: ids["Admin"], action: "team.created", name: "Editors" },
      ]),
    );
    expect(
      (await eventsOf(team.id)).map(({ name, payload }) => [name, payload]),
    ).toEqual([
      ["teams.team.created", { teamId: team.id }],
      [
        "teams.team.updated",
        { teamId: team.id, fields: ["name", "description"] },
      ],
    ]);
  });

  it("says in the list which teams the caller is in", async () => {
    const led = await newTeam("Lead", ["Second"]);
    const other = await newTeam(undefined, ["Other"]);
    const mine = async (name: string) => {
      const { teams } = (await call(name, "GET", "/api/teams")).json() as {
        teams: { id: string; isMember: boolean }[];
      };
      return [led, other].map(
        (id) => teams.find((team) => team.id === id)?.isMember,
      );
    };
    expect(await mine("Lead")).toEqual([true, false]);
    expect(await mine("Second")).toEqual([true, false]);
    expect(await mine("Other")).toEqual([false, true]);
    // In neither, an owner included.
    expect(await mine("Plain")).toEqual([false, false]);
    expect(await mine("Owner")).toEqual([false, false]);

    // It follows a change of members.
    const removed = await call(
      "Lead",
      "DELETE",
      `/api/teams/${led}/members/${ids["Second"]}`,
    );
    expect(removed.statusCode).toBe(204);
    expect(await mine("Second")).toEqual([false, false]);
  });

  it("lets a lead add and remove ordinary members of their own team only", async () => {
    const teamId = await newTeam("Lead", ["Second"]);
    const elsewhere = await newTeam(undefined, ["Other"]);

    const lead = await call("Lead", "GET", `/api/teams/${teamId}`);
    expect(lead.json()).toMatchObject({
      canManage: false,
      canChangeMembers: true,
      canReadHistory: true,
    });

    const added = await call("Lead", "POST", `/api/teams/${teamId}/members`, {
      userIds: [ids["Plain"], ids["Plain"], ids["Second"]],
    });
    expect(added.statusCode).toBe(200);
    expect(
      added
        .json()
        .members.map((m: { userId: string; isLead: boolean }) => [
          m.userId,
          m.isLead,
        ]),
    ).toEqual([
      [ids["Lead"], true],
      [ids["Second"], false],
      [ids["Plain"], false],
    ]);
    const removed = await call(
      "Lead",
      "DELETE",
      `/api/teams/${teamId}/members/${ids["Plain"]}`,
    );
    expect(removed.statusCode).toBe(204);

    const refused = [
      // Not their team.
      await call("Lead", "POST", `/api/teams/${elsewhere}/members`, {
        userIds: [ids["Plain"]],
      }),
      await call(
        "Lead",
        "DELETE",
        `/api/teams/${elsewhere}/members/${ids["Other"]}`,
      ),
      // Themselves, and lead flags.
      await call(
        "Lead",
        "DELETE",
        `/api/teams/${teamId}/members/${ids["Lead"]}`,
      ),
      await call(
        "Lead",
        "PATCH",
        `/api/teams/${teamId}/members/${ids["Second"]}`,
        {
          isLead: true,
        },
      ),
      // A plain member changes nothing, and does not leave.
      await call("Second", "POST", `/api/teams/${teamId}/members`, {
        userIds: [ids["Plain"]],
      }),
      await call(
        "Second",
        "DELETE",
        `/api/teams/${teamId}/members/${ids["Second"]}`,
      ),
    ];
    for (const response of refused) {
      expect(response.statusCode).toBe(403);
      expect(response.body).toBe(code("error.permission.denied"));
    }

    const stranger = await call(
      "Lead",
      "POST",
      `/api/teams/${teamId}/members`,
      {
        userIds: [ids["Plain"], "00000000-0000-4000-8000-000000000000"],
      },
    );
    expect(stranger.statusCode).toBe(404);
    expect(stranger.json()).toMatchObject({
      code: "error.organization.member_not_found",
    });

    const history = await historyOf("Lead", teamId);
    expect(history).toHaveLength(6);
    expect(history).toEqual(
      expect.arrayContaining(
        [
          {
            actorId: ids["Lead"],
            action: "member.removed",
            userId: ids["Plain"],
            isLead: false,
          },
          {
            actorId: ids["Lead"],
            action: "member.added",
            userId: ids["Plain"],
          },
          {
            actorId: ids["Owner"],
            action: "member.lead_set",
            userId: ids["Lead"],
          },
          {
            actorId: ids["Owner"],
            action: "member.added",
            userId: ids["Second"],
          },
          {
            actorId: ids["Owner"],
            action: "member.added",
            userId: ids["Lead"],
          },
          {
            actorId: ids["Owner"],
            action: "team.created",
            name: expect.any(String),
          },
        ].map((entry) => expect.objectContaining(entry)),
      ),
    );
    expect((await eventsOf(teamId)).map(({ name }) => name).sort()).toEqual([
      "teams.member.added",
      "teams.member.added",
      "teams.member.added",
      "teams.member.removed",
      "teams.member.updated",
      "teams.team.created",
    ]);
  });

  it("shows a team's history to owners, admins and its leads only", async () => {
    const teamId = await newTeam("Lead", ["Plain"]);
    await newTeam("Second");
    for (const who of ["Plain", "Other", "Second"]) {
      const refused = await call(who, "GET", `/api/teams/${teamId}/history`);
      expect(refused.statusCode).toBe(403);
      expect(refused.body).toBe(code("error.permission.denied"));
      expect(
        (await call(who, "GET", `/api/teams/${teamId}`)).json(),
      ).toMatchObject({ canReadHistory: false });
    }
    for (const who of ["Lead", "Admin"]) {
      expect(await historyOf(who, teamId)).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ action: "team.created" }),
        ]),
      );
      expect(
        (await call(who, "GET", `/api/teams/${teamId}`)).json(),
      ).toMatchObject({ canReadHistory: true });
    }
  });

  it("lets an owner remove anyone, a lead and themselves included", async () => {
    const teamId = await newTeam("Lead", ["Owner"]);
    for (const name of ["Lead", "Owner"]) {
      const removed = await call(
        "Owner",
        "DELETE",
        `/api/teams/${teamId}/members/${ids[name]}`,
      );
      expect(removed.statusCode).toBe(204);
    }
    const gone = await call(
      "Owner",
      "DELETE",
      `/api/teams/${teamId}/members/${ids["Owner"]}`,
    );
    expect(gone.statusCode).toBe(404);
    expect(gone.body).toBe(code("error.team.member_not_found"));
  });

  it("tells owners and admins when a team loses its last lead", async () => {
    const teamId = await newTeam("Lead", ["Second"]);
    await call(
      "Owner",
      "PATCH",
      `/api/teams/${teamId}/members/${ids["Second"]}`,
      {
        isLead: true,
      },
    );
    // One lead left: nothing to tell.
    await call(
      "Owner",
      "PATCH",
      `/api/teams/${teamId}/members/${ids["Second"]}`,
      {
        isLead: false,
      },
    );
    expect(await noLeadFor(teamId)).toEqual([]);

    const removed = await call(
      "Admin",
      "DELETE",
      `/api/teams/${teamId}/members/${ids["Lead"]}`,
    );
    expect(removed.statusCode).toBe(204);
    const [sent, ...more] = await noLeadFor(teamId);
    expect(more).toEqual([]);
    expect(sent?.actor).toBe(ids["Admin"]);
    expect([...(sent?.to ?? [])].sort()).toEqual(
      [ids["Owner"], ids["Admin"]].sort(),
    );
  });

  it("refuses to pass 500 members", async () => {
    const teamId = await newTeam();
    // 499 members of the organization, added straight to the team.
    await asCore(
      sql`with people as (
            insert into auth.user (id, name, email, email_verified)
            select gen_random_uuid(), 'P' || n, 'p' || n || '@crowd.example', true
              from generate_series(1, 499) n
            returning id)
          , joined as (
            insert into core.membership (org_id, user_id, role)
            select ${orgId}, id, 'member' from people returning user_id)
          insert into core.team_member (org_id, team_id, user_id)
          select ${orgId}, ${teamId}, user_id from joined`,
    );
    const over = await call("Owner", "POST", `/api/teams/${teamId}/members`, {
      userIds: [ids["Plain"], ids["Other"]],
    });
    expect(over.statusCode).toBe(409);
    expect(over.body).toBe(
      code("error.team.too_many_members", { maximum: 500 }),
    );
    const fits = await call("Owner", "POST", `/api/teams/${teamId}/members`, {
      userIds: [ids["Plain"]],
    });
    expect(fits.statusCode).toBe(200);
    expect(fits.json().members).toHaveLength(500);
  });

  it("keeps an archived team as it is until it is restored", async () => {
    const teamId = await newTeam("Lead", ["Second"]);
    const archived = await call("Owner", "PATCH", `/api/teams/${teamId}`, {
      archived: true,
    });
    expect(archived.json()).toMatchObject({ canChangeMembers: false });
    expect(archived.json().team.archivedAt).not.toBeNull();

    for (const response of [
      await call("Owner", "PATCH", `/api/teams/${teamId}`, { name: "Renamed" }),
      await call("Owner", "POST", `/api/teams/${teamId}/members`, {
        userIds: [ids["Plain"]],
      }),
      await call(
        "Owner",
        "DELETE",
        `/api/teams/${teamId}/members/${ids["Second"]}`,
      ),
      await call("Lead", "POST", `/api/teams/${teamId}/members`, {
        userIds: [ids["Plain"]],
      }),
    ]) {
      expect(response.statusCode).toBe(409);
      expect(response.body).toBe(code("error.team.archived"));
    }
    const listed = await call("Plain", "GET", "/api/teams?archived=only");
    expect(listed.json().teams.map((t: { id: string }) => t.id)).toContain(
      teamId,
    );
    expect(
      (await call("Plain", "GET", "/api/teams"))
        .json()
        .teams.map((t: { id: string }) => t.id),
    ).not.toContain(teamId);

    const restored = await call("Owner", "PATCH", `/api/teams/${teamId}`, {
      archived: false,
      name: "Back again",
    });
    expect(restored.statusCode).toBe(200);
    expect(restored.json().team).toMatchObject({
      archivedAt: null,
      name: "Back again",
    });
    const names = (await eventsOf(teamId)).map(({ name }) => name);
    expect(names.at(-3)).toBe("teams.team.archived");
    expect(names.slice(-2).sort()).toEqual([
      "teams.team.restored",
      "teams.team.updated",
    ]);
  });

  it("emits teams.member.removed and reports a lost lead when a lead leaves the organization", async () => {
    await invite("Leaver");
    const led = await newTeam("Leaver", ["Plain"]);
    const shared = await newTeam("Lead", ["Leaver"]);
    const removed = await call(
      "Owner",
      "DELETE",
      `/api/organizations/current/members/${ids["Leaver"]}`,
    );
    expect(removed.statusCode).toBe(204);

    for (const [teamId, isLead] of [
      [led, true],
      [shared, false],
    ] as const) {
      expect((await eventsOf(teamId)).at(-1)).toEqual({
        name: "teams.member.removed",
        payload: { teamId, userId: ids["Leaver"], isLead },
      });
      expect((await historyOf("Owner", teamId))[0]).toEqual({
        actorId: ids["Owner"],
        action: "member.removed",
        userId: ids["Leaver"],
        isLead,
      });
      const members = (
        await call("Plain", "GET", `/api/teams/${teamId}`)
      ).json().members as { userId: string }[];
      expect(members.map(({ userId }) => userId)).not.toContain(ids["Leaver"]);
    }
    // Only the team they led is left without one.
    expect(await noLeadFor(led)).toHaveLength(1);
    expect(await noLeadFor(shared)).toEqual([]);
  });

  it("lets a module read teams through the capability", async () => {
    const teamId = await newTeam("Lead", ["Plain"]);
    const archivedTeam = await newTeam(undefined, ["Plain"]);
    await call("Owner", "PATCH", `/api/teams/${archivedTeam}`, {
      archived: true,
    });
    const ctx = createModuleContext({
      services: { db: db(), cache },
      registry: app.modules,
      moduleId: "watcher",
      orgId,
      log: quietLog,
    });
    const teamsApi = await ctx.capability<Teams>("teams");
    if (!teamsApi) throw new Error("core provides teams");

    const missing = "00000000-0000-4000-8000-000000000000";
    const found = await teamsApi.get([teamId, archivedTeam, missing]);
    expect(found.teams.map(({ id }) => id)).toEqual([teamId, archivedTeam]);
    expect(found.missing).toEqual([missing]);

    const active = (await teamsApi.list()).map(({ id }) => id);
    expect(active).toContain(teamId);
    expect(active).not.toContain(archivedTeam);
    expect(
      (await teamsApi.list({ includeArchived: true })).map(({ id }) => id),
    ).toContain(archivedTeam);

    expect(
      (await teamsApi.members(teamId))?.map(({ userId, isLead }) => [
        userId,
        isLead,
      ]),
    ).toEqual([
      [ids["Lead"], true],
      [ids["Plain"], false],
    ]);
    expect(await teamsApi.members(missing)).toBeNull();
    const ofPlain = await teamsApi.teamsOf(ids["Plain"] ?? "");
    expect(ofPlain).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: teamId, isLead: false }),
        expect.objectContaining({ id: archivedTeam, isLead: false }),
      ]),
    );
  });
});
