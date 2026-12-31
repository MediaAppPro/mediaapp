// Notifying teams (#103, step 6): `ctx.notify` names teams, and the
// delivery job expands them into their members as they are when it runs,
// once per person, then applies the usual rules; who can open a workspace is
// decided for every recipient in one query.
import { randomUUID } from "node:crypto";
import {
  type Cache,
  type QueuedJob,
  type RuntimeLogger,
  NOTIFICATION_DELIVERY_JOB,
  createModuleContext,
  defineModule,
  deliverNotification,
  openSetup,
  setModuleEnabled,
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
  testKind,
} from "./testing.ts";

const PASSWORD = "correct horse battery";
const BASE = "/api/organizations/current";

const projects = defineModule({
  id: "projects",
  notifications: {
    task_assigned: { default: "on", scope: "organization", kind: testKind },
    task_due: { default: "on", scope: "workspace", kind: testKind },
  },
});

const quietLog: RuntimeLogger = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
  child: () => quietLog,
};

const PEOPLE = ["Ben", "Cyd", "Dan", "Eve", "Fay", "Gus"] as const;
type Person = "Ana" | (typeof PEOPLE)[number];

describe("notifying teams", () => {
  let database: TestDatabase;
  let cache: Cache;
  let app: FastifyInstance;
  let orgId: string;
  let anaCookie: string;
  const ids: Partial<Record<Person, string>> = {};
  const workspaces: Record<number, string> = {};
  let teams = 0;

  const db = () => database.client.db;
  const idOf = (who: Person) => ids[who] ?? "";

  const call = (
    method: "GET" | "POST" | "PATCH" | "DELETE",
    url: string,
    payload?: Record<string, unknown>,
  ) =>
    app.inject({
      method,
      url,
      headers: { origin: TEST_ORIGIN, cookie: anaCookie },
      ...(payload === undefined ? {} : { payload }),
    });

  const asCore = (query: ReturnType<typeof sql>) =>
    withOrgContext(db(), orgId, async (tx) => {
      await tx.execute(sql`select set_config('app.whole_org', 'on', true)`);
      return tx.execute(query);
    });

  /** Members of the organization, written straight to the tables. */
  const addPeople = async (count: number, prefix: string) => {
    const { rows } = await withOrgContext(db(), orgId, (tx) =>
      tx.execute<{ id: string }>(
        sql`with people as (
              insert into auth.user (id, name, email, email_verified)
              select gen_random_uuid(), ${prefix} || n, ${prefix} || n || '@example.com', true
                from generate_series(1, ${count}::int) n
              returning id)
            insert into core.membership (org_id, user_id, role)
            select ${orgId}, id, 'member' from people
            returning user_id::text as id`,
      ),
    );
    return rows.map((row) => row.id);
  };

  const newTeam = async (members: string[] = []) => {
    teams += 1;
    const created = await call("POST", "/api/teams", { name: `Team ${teams}` });
    expect(created.statusCode).toBe(201);
    const teamId = created.json().team.id as string;
    if (members.length > 0) await addMembers(teamId, members);
    return teamId;
  };

  const addMembers = async (teamId: string, userIds: string[]) => {
    const added = await call("POST", `/api/teams/${teamId}/members`, {
      userIds,
    });
    expect(added.statusCode).toBe(200);
  };

  const notify = (
    type: string,
    input: Record<string, unknown>,
    actor?: Person,
  ) => {
    const ctx = createModuleContext({
      services: { db: db(), cache },
      registry: app.modules,
      moduleId: "projects",
      orgId,
      log: quietLog,
      ...(actor ? { user: { id: idOf(actor), role: "member" } } : {}),
    });
    return ctx.db.tx(() => ctx.notify(type, input as never));
  };

  const takeDeliveries = () =>
    withOrgContext(db(), orgId, async (tx) => {
      const { rows } = await tx.execute<{ body: QueuedJob }>(
        sql`delete from core.outbox where name = ${NOTIFICATION_DELIVERY_JOB} returning body`,
      );
      return rows.map((row) => row.body);
    });

  /** Runs every pending delivery job; how many rows they wrote. */
  const deliverPending = async () => {
    let written = 0;
    for (const job of await takeDeliveries()) {
      written += await deliverNotification(
        { db: db(), cache },
        app.modules,
        job,
      );
    }
    return written;
  };

  /** How many notifications of `sourceId` `userId` has. */
  const received = async (userId: string, sourceId: string) => {
    const { rows } = await withOrgContext(db(), orgId, async (tx) => {
      await tx.execute(sql`select set_config('app.user_id', ${userId}, true)`);
      return tx.execute<{ count: number }>(
        sql`select count(*)::int as count from core.notifications
             where source_id = ${sourceId}`,
      );
    });
    return rows[0]?.count ?? 0;
  };

  const receivers = async (sourceId: string, people: readonly Person[]) => {
    const got: Partial<Record<Person, number>> = {};
    for (const who of people) {
      const count = await received(idOf(who), sourceId);
      if (count > 0) got[who] = count;
    }
    return got;
  };

  beforeAll(async () => {
    database = await createTestDatabase();
    cache = await createTestCache();
    await syncMultiTenant(db(), true);
    app = buildTestApp(database.client, cache, { multiTenant: true }, {}, [
      projects,
    ]);
    const setup = await app.inject({
      method: "POST",
      url: "/api/setup",
      headers: { origin: TEST_ORIGIN },
      payload: {
        token: await openSetup(db()),
        email: "ana@example.com",
        name: "Ana",
        password: PASSWORD,
        organization: { name: "Alpha", slug: "alpha" },
      },
    });
    expect(setup.statusCode).toBe(201);
    orgId = setup.json().orgId;
    anaCookie = cookiesFrom(setup.headers["set-cookie"]);
    ids.Ana = setup.json().userId;
    await setModuleEnabled(
      { db: db(), cache },
      app.modules,
      orgId,
      "projects",
      true,
    );
    const people = await addPeople(PEOPLE.length, "person");
    PEOPLE.forEach((who, index) => {
      ids[who] = people[index] ?? "";
    });
    const created = await call("POST", `${BASE}/workspaces`, { name: "Desk" });
    expect(created.statusCode).toBe(201);
    const listed = await call("GET", `${BASE}/bootstrap`);
    for (const workspace of listed.json().workspaces as {
      id: string;
      number: number;
    }[]) {
      workspaces[workspace.number] = workspace.id;
    }
  });

  afterAll(async () => {
    await app.close();
    cache.disconnect();
    await database.drop();
  });

  beforeEach(async () => {
    await takeDeliveries();
  });

  it("sends once to a person in two notified teams, or named and in a team", async () => {
    const first = await newTeam([idOf("Ben"), idOf("Cyd")]);
    const second = await newTeam([idOf("Cyd"), idOf("Dan")]);
    const sourceId = await notify("task_assigned", {
      to: [idOf("Ben"), idOf("Ben").toUpperCase()],
      teams: [first, second, second.toUpperCase()],
    });
    expect(await deliverPending()).toBe(3);
    expect(await receivers(sourceId, ["Ana", ...PEOPLE])).toEqual({
      Ben: 1,
      Cyd: 1,
      Dan: 1,
    });
  });

  it("leaves the actor out when a team reaches them", async () => {
    const teamId = await newTeam([idOf("Ben"), idOf("Cyd")]);
    const sourceId = await notify("task_assigned", { teams: [teamId] }, "Ben");
    await deliverPending();
    expect(await receivers(sourceId, ["Ben", "Cyd"])).toEqual({ Cyd: 1 });
  });

  it("expands an archived team to nobody", async () => {
    const teamId = await newTeam([idOf("Eve")]);
    const sourceId = await notify("task_assigned", { teams: [teamId] });
    const archived = await call("PATCH", `/api/teams/${teamId}`, {
      archived: true,
    });
    expect(archived.statusCode).toBe(200);
    expect(await deliverPending()).toBe(0);
    expect(await received(idOf("Eve"), sourceId)).toBe(0);
  });

  it("expands to nobody for an unknown team or another organization's", async () => {
    const beta = await call("POST", "/api/organizations", {
      name: "Beta",
      slug: "beta",
    });
    expect(beta.statusCode).toBe(201);
    const betaId = beta.json().orgId as string;
    const { rows } = await withOrgContext(db(), betaId, async (tx) => {
      await tx.execute(sql`select set_config('app.whole_org', 'on', true)`);
      return tx.execute<{ id: string }>(
        sql`with made as (
              insert into core.team (org_id, name, name_key)
              values (${betaId}, 'Beta team', 'beta team') returning id)
            insert into core.team_member (org_id, team_id, user_id)
            select ${betaId}, id, ${idOf("Ana")} from made
            returning team_id::text as id`,
      );
    });
    const sourceId = await notify(
      "task_assigned",
      { teams: [rows[0]?.id, randomUUID()] },
      "Ben",
    );
    expect(await deliverPending()).toBe(0);
    expect(await received(idOf("Ana"), sourceId)).toBe(0);
  });

  it("reaches the members a team has when it delivers, and nobody who joins after", async () => {
    const teamId = await newTeam([idOf("Ben")]);
    const sourceId = await notify("task_assigned", { teams: [teamId] });
    // Joins between the call and the delivery: counted.
    await addMembers(teamId, [idOf("Fay")]);
    // Leaves in the same span: not counted.
    const left = await call(
      "DELETE",
      `/api/teams/${teamId}/members/${idOf("Ben")}`,
    );
    expect(left.statusCode).toBe(204);
    await deliverPending();
    // Joins after the delivery.
    await addMembers(teamId, [idOf("Gus")]);
    await deliverPending();
    expect(await receivers(sourceId, ["Ben", "Fay", "Gus"])).toEqual({
      Fay: 1,
    });
  });

  it("reaches only the team members who can open the workspace", async () => {
    const inDesk = await newTeam([idOf("Cyd")]);
    const roles = await call("GET", `${BASE}/workspace-roles`);
    const contributor = (
      roles.json().roles as { id: string; key: string | null }[]
    ).find(({ key }) => key === "contributor");
    const added = await call("POST", `${BASE}/workspaces/1/teams`, {
      teamId: inDesk,
      roleId: contributor?.id,
    });
    expect(added.statusCode).toBe(201);
    const notified = await newTeam([idOf("Cyd"), idOf("Dan")]);
    const sourceId = await notify("task_due", {
      to: [idOf("Ana")],
      teams: [notified],
      workspace: workspaces[1],
    });
    await deliverPending();
    expect(await receivers(sourceId, ["Ana", "Cyd", "Dan"])).toEqual({
      Ana: 1,
      Cyd: 1,
    });
  });

  it("resolves 500 recipients without a statement per recipient", async () => {
    const crowd = await addPeople(500, "crowd");
    const teamId = await newTeam();
    await asCore(
      sql`insert into core.team_member (org_id, team_id, user_id)
          select ${orgId}, ${teamId}, unnest(${sql.param(crowd)}::uuid[])`,
    );
    // The team opens workspace 1 through its role there.
    await asCore(
      sql`insert into core.team_workspace (org_id, team_id, workspace_id, role_id)
          select ${orgId}, ${teamId}, ${workspaces[1]},
                 (select id from core.workspace_roles
                   where org_id = ${orgId} and key = 'contributor')`,
    );
    // Half named directly as well, so they are counted once.
    const sourceId = await notify("task_due", {
      to: crowd.slice(0, 250),
      teams: [teamId],
      workspace: workspaces[1],
    });
    const jobs = await takeDeliveries();
    expect(jobs).toHaveLength(1);

    // Counts every statement sent on a connection the pool hands out.
    const pool = database.client.pool;
    const spies: { mock: { calls: unknown[] }; mockRestore(): void }[] = [];
    const watched = new Set<unknown>();
    const watch = (client: { query: (...args: never[]) => unknown }) => {
      if (watched.has(client)) return;
      watched.add(client);
      spies.push(vi.spyOn(client, "query"));
    };
    pool.on("acquire", watch);
    let written = 0;
    try {
      for (const job of jobs) {
        written += await deliverNotification(
          { db: db(), cache },
          app.modules,
          job,
        );
      }
    } finally {
      pool.off("acquire", watch);
    }
    const statements = spies.reduce(
      (sum, spy) => sum + spy.mock.calls.length,
      0,
    );
    for (const spy of spies) spy.mockRestore();

    expect(written).toBe(500);
    expect(await received(crowd[0] ?? "", sourceId)).toBe(1);
    expect(await received(crowd[499] ?? "", sourceId)).toBe(1);
    expect(statements).toBeGreaterThan(0);
    expect(statements).toBeLessThan(40);
  });
});
