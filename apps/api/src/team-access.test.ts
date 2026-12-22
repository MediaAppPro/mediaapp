// Teams give access (#103, step 4): a team that is a member of a workspace
// gives its role there to every one of its members, in the next request;
// leaving the team, removing the team from the workspace, archiving the
// team, the workspace or (where the database would allow it) the role takes
// it away. The routes that add, change and remove a team follow the #119
// rules, with decision 11 for a team the caller is in; the bootstrap, the
// header guard, `ctx.can`, `usersWhoCanOpen`, the holders count and the
// refusal to archive a held role (decision 12) all count team roles.
import {
  type Cache,
  type ModuleWorkspace,
  createWorkspace,
  defineModule,
  moduleContext,
  openSetup,
  setModuleEnabled,
  syncMultiTenant,
  usersWhoCanOpen,
  withOrgContext,
} from "@mediaapp/core/host";
import { WORKSPACE_HEADER } from "@mediaapp/shared";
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
const EDIT = "notes.task.edit";
const APPROVE = "notes.task.approve";
/** Held by no starting role, so a manager does not hold it. */
const SECRET = "notes.task.secret";

const notes = defineModule({
  id: "notes",
  permissions: [
    {
      key: EDIT,
      scope: "workspace",
      defaultRoles: ["manager", "contributor"],
    },
    { key: APPROVE, scope: "workspace", defaultRoles: ["manager"] },
    { key: SECRET, scope: "workspace", defaultRoles: [] },
  ],
  routes: async (app: FastifyInstance) => {
    app.get<{ Querystring: { permission: string; workspace: string } }>(
      "/can",
      async (request) => {
        const { permission, workspace } = request.query;
        return {
          allowed: await moduleContext(request).can(permission, { workspace }),
        };
      },
    );
  },
});

type Method = "GET" | "POST" | "PATCH" | "DELETE";

const code = (value: string, params: Record<string, unknown> = {}) =>
  JSON.stringify({ code: value, params });

const PEOPLE = [
  "Manager",
  "Plain",
  "Other",
  "Ann",
  "Ben",
  "Cal",
  "Dan",
  "Eve",
  "Fay",
  "Gus",
  "Hal",
] as const;
type Person = "Owner" | "Admin" | (typeof PEOPLE)[number];

describe("teams in workspaces", () => {
  let database: TestDatabase;
  let cache: Cache;
  let app: FastifyInstance;
  let orgId: string;
  const cookies: Partial<Record<Person, string>> = {};
  const ids: Partial<Record<Person, string>> = {};
  const roles: Record<string, string> = {};
  /** Workspace 1: the manager manages it through a direct manager role. */
  let studio: ModuleWorkspace;
  /** Workspace 2. */
  let promo: ModuleWorkspace;
  /** Workspace 3, archived by one test. */
  let old: ModuleWorkspace;

  const db = () => database.client.db;
  const idOf = (who: Person) => ids[who] ?? "";

  const call = (
    who: Person,
    method: Method,
    url: string,
    payload?: Record<string, unknown>,
    workspace?: string,
  ) =>
    app.inject({
      method,
      url,
      headers: {
        origin: TEST_ORIGIN,
        cookie: cookies[who] ?? "",
        ...(workspace === undefined ? {} : { [WORKSPACE_HEADER]: workspace }),
      },
      ...(payload === undefined ? {} : { payload }),
    });

  const asCore = <T extends Record<string, unknown>>(
    query: ReturnType<typeof sql>,
  ) =>
    withOrgContext(db(), orgId, async (tx) => {
      await tx.execute(sql`select set_config('app.whole_org', 'on', true)`);
      return (await tx.execute<T>(query)).rows;
    });

  const members = (number: number) =>
    `/api/organizations/current/workspaces/${number}/members`;
  const teamsIn = (number: number) =>
    `/api/organizations/current/workspaces/${number}/teams`;
  const ROLES = "/api/organizations/current/workspace-roles";

  /** Whether the header guard lets `who` into `workspace` now. */
  const opens = async (who: Person, workspace: ModuleWorkspace) => {
    const response = await call(
      who,
      "GET",
      "/api/organizations/current/bootstrap",
      undefined,
      workspace.id,
    );
    if (response.statusCode === 200) return true;
    expect(response.statusCode).toBe(403);
    expect(response.json().code).toBe("error.workspace.unavailable");
    return false;
  };

  /** The numbers of the workspaces the bootstrap lists, and those managed. */
  const bootstrap = async (who: Person) => {
    const response = await call(
      who,
      "GET",
      "/api/organizations/current/bootstrap",
    );
    expect(response.statusCode).toBe(200);
    const body = response.json() as {
      workspaces: { number: number }[];
      manageMembersIn: number[];
    };
    return {
      listed: body.workspaces.map(({ number }) => number),
      manages: body.manageMembersIn,
    };
  };

  const can = async (
    who: Person,
    permission: string,
    workspace: ModuleWorkspace,
  ) => {
    const query = new URLSearchParams({ permission, workspace: workspace.id });
    const response = await call(who, "GET", `/api/m/notes/can?${query}`);
    expect(response.statusCode).toBe(200);
    return response.json().allowed as boolean;
  };

  const invite = async (name: Person, role: "admin" | "member" = "member") => {
    const created = await call(
      "Owner",
      "POST",
      "/api/organizations/current/invitations",
      { email: `${name.toLowerCase()}@example.com`, role },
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
  /** A new team made by the owner, with `people` as its members. */
  const newTeam = async (people: Person[] = []) => {
    teams += 1;
    const created = await call("Owner", "POST", "/api/teams", {
      name: `Team ${teams}`,
    });
    expect(created.statusCode).toBe(201);
    const teamId = created.json().team.id as string;
    if (people.length > 0) {
      const added = await call(
        "Owner",
        "POST",
        `/api/teams/${teamId}/members`,
        {
          userIds: people.map(idOf),
        },
      );
      expect(added.statusCode).toBe(200);
    }
    return teamId;
  };

  /** Adds `teamId` to the workspace numbered `number`, as `who`. */
  const addTeam = (who: Person, number: number, teamId: string, role: string) =>
    call(who, "POST", teamsIn(number), { teamId, roleId: roles[role] });

  const newRole = async (name: string, grant: string[]) => {
    const created = await call("Owner", "POST", ROLES, { name });
    expect(created.statusCode).toBe(201);
    const roleId = created.json().id as string;
    if (grant.length > 0) {
      const granted = await call(
        "Owner",
        "PATCH",
        `${ROLES}/${roleId}/permissions`,
        { grant },
      );
      expect(granted.statusCode).toBe(200);
    }
    roles[name] = roleId;
    return roleId;
  };

  const roleView = async (roleId: string) => {
    const response = await call("Owner", "GET", ROLES);
    expect(response.statusCode).toBe(200);
    const found = (
      response.json().roles as {
        id: string;
        holders: number;
        teamHolders: Record<string, unknown>[];
      }[]
    ).find(({ id }) => id === roleId);
    if (!found) throw new Error("No such role.");
    return found;
  };

  beforeAll(async () => {
    database = await createTestDatabase();
    cache = await createTestCache();
    await syncMultiTenant(db(), true);
    app = buildTestApp(database.client, cache, { multiTenant: true }, {}, [
      notes,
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
    cookies.Owner = cookiesFrom(setup.headers["set-cookie"]);
    orgId = setup.json().orgId;
    ids.Owner = setup.json().userId;
    await setModuleEnabled(
      { db: db(), cache },
      app.modules,
      orgId,
      "notes",
      true,
    );
    // With one workspace, everyone joins workspace 0 as contributor; the
    // workspaces below are reached through teams only, but for the
    // manager's own role in the studio.
    await invite("Admin", "admin");
    for (const name of PEOPLE) await invite(name);
    studio = await createWorkspace(db(), orgId, "Studio");
    promo = await createWorkspace(db(), orgId, "Promo");
    old = await createWorkspace(db(), orgId, "Old");
    for (const row of await asCore<{ id: string; key: string }>(
      sql`select id, key from core.workspace_roles where org_id = ${orgId} and key is not null`,
    )) {
      roles[row.key] = row.id;
    }
    await asCore(
      sql`insert into core.workspace_members (org_id, workspace_id, user_id, role_id)
          values (${orgId}, ${studio.id}, ${idOf("Manager")}, ${roles["manager"]})`,
    );
    await newRole("Power", [EDIT, APPROVE, SECRET]);
  });

  afterAll(async () => {
    await app.close();
    await cache.quit();
    await database.drop();
  });

  it("gives a team's role to its members, and takes it away in the next request", async () => {
    const teamId = await newTeam(["Plain", "Other"]);
    expect(await opens("Plain", studio)).toBe(false);
    expect((await bootstrap("Plain")).listed).toEqual([0]);

    const added = await addTeam("Owner", 1, teamId, "contributor");
    expect(added.statusCode).toBe(201);
    expect(added.json()).toEqual({
      teamId,
      name: "Team 1",
      archived: false,
      roleId: roles["contributor"],
      memberCount: 2,
      canChange: true,
      canRemove: true,
    });
    expect(await opens("Plain", studio)).toBe(true);
    expect((await bootstrap("Plain")).listed).toEqual([0, 1]);
    expect(await can("Plain", EDIT, studio)).toBe(true);
    expect(await can("Plain", APPROVE, studio)).toBe(false);
    expect(
      await usersWhoCanOpen(
        db(),
        orgId,
        [idOf("Plain"), idOf("Other"), idOf("Ann")],
        studio.id,
      ),
    ).toEqual([idOf("Plain"), idOf("Other")]);

    // Leaving the team: no access from the next request on, and the app's
    // choice of workspace falls back on the guard's answer (#129).
    const left = await call(
      "Owner",
      "DELETE",
      `/api/teams/${teamId}/members/${idOf("Plain")}`,
    );
    expect(left.statusCode).toBe(204);
    expect(await opens("Plain", studio)).toBe(false);
    expect((await bootstrap("Plain")).listed).toEqual([0]);
    expect(await can("Plain", EDIT, studio)).toBe(false);
    expect(await opens("Other", studio)).toBe(true);

    // The team leaving the workspace.
    const removed = await call("Owner", "DELETE", `${teamsIn(1)}/${teamId}`);
    expect(removed.statusCode).toBe(204);
    expect(await opens("Other", studio)).toBe(false);
    expect(
      await usersWhoCanOpen(db(), orgId, [idOf("Other")], studio.id),
    ).toEqual([]);

    const history = await asCore<{
      actor_id: string;
      subject_type: string;
      change: Record<string, unknown>;
    }>(
      sql`select actor_id, subject_type, change from core.access_history
           where org_id = ${orgId}
             and (subject_id = ${teamId} or change->>'teamId' = ${teamId})
             and change->>'action' not like 'member.%'
             and change->>'action' <> 'team.created'
           order by at, id`,
    );
    expect(history).toEqual(
      expect.arrayContaining([
        {
          actor_id: idOf("Owner"),
          subject_type: "workspace",
          change: {
            action: "team.added",
            teamId,
            roleId: roles["contributor"],
          },
        },
        {
          actor_id: idOf("Owner"),
          subject_type: "team",
          change: {
            action: "workspace.added",
            workspaceId: studio.id,
            roleId: roles["contributor"],
          },
        },
        {
          actor_id: idOf("Owner"),
          subject_type: "workspace",
          change: {
            action: "team.removed",
            teamId,
            roleId: roles["contributor"],
          },
        },
        {
          actor_id: idOf("Owner"),
          subject_type: "team",
          change: {
            action: "workspace.removed",
            workspaceId: studio.id,
            roleId: roles["contributor"],
          },
        },
      ]),
    );
    expect(history).toHaveLength(4);
    const events = await asCore<{ name: string; payload: unknown }>(
      sql`select name, body->'payload' as payload from core.outbox
           where kind = 'event' and name like 'teams.workspace.%'
             and body->'payload'->>'teamId' = ${teamId}
           order by created_at, id`,
    );
    expect(events).toEqual([
      {
        name: "teams.workspace.added",
        payload: {
          teamId,
          workspaceId: studio.id,
          roleId: roles["contributor"],
        },
      },
      {
        name: "teams.workspace.removed",
        payload: {
          teamId,
          workspaceId: studio.id,
          roleId: roles["contributor"],
        },
      },
    ]);
  });

  it("unions a person's direct role and their teams' roles in ctx.can and the bootstrap", async () => {
    await asCore(
      sql`insert into core.workspace_members (org_id, workspace_id, user_id, role_id)
          values (${orgId}, ${promo.id}, ${idOf("Ann")}, ${roles["contributor"]})`,
    );
    expect(await can("Ann", APPROVE, promo)).toBe(false);
    expect((await bootstrap("Ann")).manages).toEqual([]);

    const teamId = await newTeam(["Ann"]);
    expect((await addTeam("Owner", 2, teamId, "manager")).statusCode).toBe(201);
    expect(await can("Ann", APPROVE, promo)).toBe(true);
    expect(await can("Ann", EDIT, promo)).toBe(true);
    expect((await bootstrap("Ann")).manages).toEqual([2]);
    // Managing through a team opens the members page, which lists it.
    const page = await call("Ann", "GET", members(2));
    expect(page.statusCode).toBe(200);
    expect(page.json().teams).toEqual([
      expect.objectContaining({
        teamId,
        roleId: roles["manager"],
        // Decision 11: not a team the caller is in.
        canChange: false,
        canRemove: true,
      }),
    ]);

    const changed = await call("Owner", "PATCH", `${teamsIn(2)}/${teamId}`, {
      roleId: roles["reviewer"],
    });
    expect(changed.statusCode).toBe(200);
    expect(changed.json().roleId).toBe(roles["reviewer"]);
    expect(await can("Ann", APPROVE, promo)).toBe(false);
    expect(await can("Ann", EDIT, promo)).toBe(true);
    expect((await bootstrap("Ann")).manages).toEqual([]);
    expect(
      await asCore<{ name: string }>(
        sql`select name from core.outbox
             where kind = 'event' and body->'payload'->>'teamId' = ${teamId}
               and name = 'teams.workspace.updated'`,
      ),
    ).toHaveLength(1);
  });

  it("says in the bootstrap who leads a team that is not archived", async () => {
    const leads = async (who: Person) =>
      (await call(who, "GET", "/api/organizations/current/bootstrap")).json()
        .leadsTeam as boolean;
    const change = (method: Method, url: string, body: object) =>
      call("Owner", method, url, body as Record<string, unknown>);
    const teamId = await newTeam(["Ann", "Ben"]);
    expect(await leads("Ann")).toBe(false);
    const lead = `/api/teams/${teamId}/members/${idOf("Ann")}`;
    expect((await change("PATCH", lead, { isLead: true })).statusCode).toBe(
      200,
    );
    expect(await leads("Ann")).toBe(true);
    // An ordinary member of the same team, and the owner who made it.
    expect(await leads("Ben")).toBe(false);
    expect(await leads("Owner")).toBe(false);
    for (const archived of [true, false]) {
      const url = `/api/teams/${teamId}`;
      expect((await change("PATCH", url, { archived })).statusCode).toBe(200);
      expect(await leads("Ann")).toBe(!archived);
    }
    expect((await change("PATCH", lead, { isLead: false })).statusCode).toBe(
      200,
    );
    expect(await leads("Ann")).toBe(false);
  });

  it("gives nothing through an archived team, a team in an archived workspace, or an archived role", async () => {
    const teamId = await newTeam(["Ben"]);
    expect((await addTeam("Owner", 1, teamId, "contributor")).statusCode).toBe(
      201,
    );
    expect(await opens("Ben", studio)).toBe(true);

    const archive = (archived: boolean) =>
      call("Owner", "PATCH", `/api/teams/${teamId}`, { archived });
    expect((await archive(true)).statusCode).toBe(200);
    expect(await opens("Ben", studio)).toBe(false);
    expect(await can("Ben", EDIT, studio)).toBe(false);
    // The row stays, and an archived team's role cannot change.
    const page = await call("Owner", "GET", members(1));
    expect(page.json().teams).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ teamId, archived: true, canChange: false }),
      ]),
    );
    const refused = await call("Owner", "PATCH", `${teamsIn(1)}/${teamId}`, {
      roleId: roles["reviewer"],
    });
    expect(refused.statusCode).toBe(409);
    expect(refused.body).toBe(code("error.team.archived"));
    expect((await archive(false)).statusCode).toBe(200);
    expect(await opens("Ben", studio)).toBe(true);

    // An archived workspace.
    const elsewhere = await newTeam(["Cal"]);
    expect(
      (await addTeam("Owner", 3, elsewhere, "contributor")).statusCode,
    ).toBe(201);
    expect(await opens("Cal", old)).toBe(true);
    const closed = await call(
      "Owner",
      "PATCH",
      "/api/organizations/current/workspaces/3",
      { archived: true },
    );
    expect(closed.statusCode).toBe(200);
    expect(await opens("Cal", old)).toBe(false);
    expect((await bootstrap("Cal")).listed).toEqual([0]);

    // An archived role. The database refuses to archive a role a team
    // holds (decision 12); with its check turned off, as a later bug or a
    // hand edit might leave it, the role still gives nothing.
    const roleId = await newRole("Temporary", [EDIT]);
    const temp = await newTeam(["Dan"]);
    expect((await addTeam("Owner", 1, temp, "Temporary")).statusCode).toBe(201);
    expect(await can("Dan", EDIT, studio)).toBe(true);
    await withOrgContext(db(), orgId, async (tx) => {
      await tx.execute(sql`select set_config('app.whole_org', 'on', true)`);
      await tx.execute(
        sql`alter table core.workspace_roles disable trigger workspace_roles_in_use`,
      );
      await tx.execute(
        sql`update core.workspace_roles set archived_at = now() where id = ${roleId}`,
      );
      await tx.execute(
        sql`alter table core.workspace_roles enable trigger workspace_roles_in_use`,
      );
    });
    expect(await opens("Dan", studio)).toBe(false);
    expect(await can("Dan", EDIT, studio)).toBe(false);
  });

  it("holds a manager to the #119 rules for teams, and to decision 11 for their own", async () => {
    // Within the manager's permissions in the studio: allowed.
    const plain = await newTeam(["Eve"]);
    const added = await addTeam("Manager", 1, plain, "contributor");
    expect(added.statusCode).toBe(201);
    expect(added.json()).toMatchObject({ canChange: true, canRemove: true });
    expect(await opens("Eve", studio)).toBe(true);

    // Rule 2: a role with a permission the manager does not hold.
    const strong = await newTeam(["Fay"]);
    const tooMuch = await addTeam("Manager", 1, strong, "Power");
    expect(tooMuch.statusCode).toBe(403);
    expect(tooMuch.body).toBe(code("error.workspace.role_not_allowed"));
    const raising = await call("Manager", "PATCH", `${teamsIn(1)}/${plain}`, {
      roleId: roles["Power"],
    });
    expect(raising.body).toBe(code("error.workspace.role_not_allowed"));

    // Rule 3: a team whose role is beyond the manager's.
    expect((await addTeam("Owner", 1, strong, "Power")).statusCode).toBe(201);
    const page = await call("Manager", "GET", members(1));
    expect(page.json().teams).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          teamId: strong,
          canChange: false,
          canRemove: false,
        }),
      ]),
    );
    for (const response of [
      await call("Manager", "PATCH", `${teamsIn(1)}/${strong}`, {
        roleId: roles["contributor"],
      }),
      await call("Manager", "DELETE", `${teamsIn(1)}/${strong}`),
    ]) {
      expect(response.statusCode).toBe(403);
      expect(response.body).toBe(code("error.workspace.role_not_allowed"));
    }

    // Decision 11: a team the manager is in.
    const own = await newTeam(["Manager", "Eve"]);
    expect((await addTeam("Manager", 1, own, "contributor")).statusCode).toBe(
      201,
    );
    const ownChange = await call("Manager", "PATCH", `${teamsIn(1)}/${own}`, {
      roleId: roles["reviewer"],
    });
    expect(ownChange.statusCode).toBe(403);
    expect(ownChange.body).toBe(code("error.workspace.own_role"));
    expect(
      (await call("Manager", "DELETE", `${teamsIn(1)}/${own}`)).statusCode,
    ).toBe(204);
    // An owner or admin is held to none of this.
    expect(
      (
        await call("Admin", "PATCH", `${teamsIn(1)}/${strong}`, {
          roleId: roles["contributor"],
        })
      ).statusCode,
    ).toBe(200);

    // Leading a team gives no right to add it anywhere.
    const notManager = await addTeam("Eve", 1, own, "contributor");
    expect(notManager.statusCode).toBe(403);
    expect(notManager.body).toBe(code("error.workspace.not_member"));
  });

  it("answers a team that is already there, missing, unknown or archived", async () => {
    const teamId = await newTeam();
    expect((await addTeam("Owner", 2, teamId, "reviewer")).statusCode).toBe(
      201,
    );
    const again = await addTeam("Owner", 2, teamId, "reviewer");
    expect(again.statusCode).toBe(409);
    expect(again.body).toBe(code("error.team.workspace_exists"));

    const absent = await call("Owner", "PATCH", `${teamsIn(1)}/${teamId}`, {
      roleId: roles["reviewer"],
    });
    expect(absent.statusCode).toBe(404);
    expect(absent.body).toBe(code("error.team.workspace_not_found"));
    expect(
      (await call("Owner", "DELETE", `${teamsIn(1)}/${teamId}`)).body,
    ).toBe(code("error.team.workspace_not_found"));

    const unknown = await addTeam(
      "Owner",
      1,
      "00000000-0000-4000-8000-000000000000",
      "reviewer",
    );
    expect(unknown.statusCode).toBe(404);
    expect(unknown.body).toBe(code("error.team.not_found"));

    const archived = await newTeam();
    await call("Owner", "PATCH", `/api/teams/${archived}`, { archived: true });
    const closed = await addTeam("Owner", 1, archived, "reviewer");
    expect(closed.statusCode).toBe(409);
    expect(closed.body).toBe(code("error.team.archived"));
  });

  it("counts team holders of a role, and says which teams keep it from being archived", async () => {
    const roleId = await newRole("Pair", [EDIT]);
    const pair = await newTeam(["Plain", "Other"]);
    expect((await addTeam("Owner", 1, pair, "Pair")).statusCode).toBe(201);
    await asCore(
      sql`insert into core.workspace_members (org_id, workspace_id, user_id, role_id)
          values (${orgId}, ${promo.id}, ${idOf("Plain")}, ${roleId})`,
    );
    const holding = {
      teamId: pair,
      team: expect.any(String),
      teamArchived: false,
      workspaceId: studio.id,
      workspaceNumber: 1,
      workspaceArchived: false,
    };
    expect(await roleView(roleId)).toMatchObject({
      holders: 2,
      teamHolders: [holding],
    });

    // An archived team's people are not counted; it still holds the role.
    await call("Owner", "PATCH", `/api/teams/${pair}`, { archived: true });
    expect(await roleView(roleId)).toMatchObject({
      holders: 1,
      teamHolders: [{ ...holding, teamArchived: true }],
    });

    // Held only by a team with no members: nobody counts, and archiving is
    // still refused, with the teams in the refusal.
    const lonely = await newRole("Lonely", []);
    const empty = await newTeam();
    expect((await addTeam("Owner", 2, empty, "Lonely")).statusCode).toBe(201);
    const view = await roleView(lonely);
    expect(view.holders).toBe(0);
    const refused = await call("Owner", "PATCH", `${ROLES}/${lonely}`, {
      archived: true,
    });
    expect(refused.statusCode).toBe(409);
    expect(refused.json()).toEqual({
      code: "error.workspace_role.in_use",
      params: {
        holders: 0,
        teams: [
          {
            teamId: empty,
            team: expect.any(String),
            teamArchived: false,
            workspaceId: promo.id,
            workspaceNumber: 2,
            workspaceArchived: false,
          },
        ],
      },
    });

    // Once the team leaves, the role can be archived.
    expect(
      (await call("Owner", "DELETE", `${teamsIn(2)}/${empty}`)).statusCode,
    ).toBe(204);
    expect(
      (await call("Owner", "PATCH", `${ROLES}/${lonely}`, { archived: true }))
        .statusCode,
    ).toBe(200);
  });

  it("hides a workspace the viewer cannot open in a team's history", async () => {
    const teamId = await newTeam();
    const lead = await call("Owner", "POST", `/api/teams/${teamId}/members`, {
      userIds: [idOf("Fay")],
    });
    expect(lead.statusCode).toBe(200);
    expect(
      (
        await call(
          "Owner",
          "PATCH",
          `/api/teams/${teamId}/members/${idOf("Fay")}`,
          {
            isLead: true,
          },
        )
      ).statusCode,
    ).toBe(200);
    // Fay is in workspace 0 and, through another team, the studio; not in
    // the promo workspace.
    expect((await addTeam("Owner", 2, teamId, "reviewer")).statusCode).toBe(
      201,
    );
    expect(
      (await call("Owner", "DELETE", `${teamsIn(2)}/${teamId}`)).statusCode,
    ).toBe(204);
    const history = async (who: Person) => {
      const response = await call(who, "GET", `/api/teams/${teamId}/history`);
      expect(response.statusCode).toBe(200);
      return (response.json().entries as { change: Record<string, unknown> }[])
        .map(({ change }) => change)
        .filter(({ action }) => String(action).startsWith("workspace."));
    };
    expect(await opens("Fay", promo)).toBe(false);
    expect(await history("Fay")).toEqual([
      expect.objectContaining({
        action: "workspace.removed",
        workspaceId: null,
      }),
      expect.objectContaining({ action: "workspace.added", workspaceId: null }),
    ]);
    expect(await history("Owner")).toEqual([
      expect.objectContaining({ workspaceId: promo.id }),
      expect.objectContaining({ workspaceId: promo.id }),
    ]);
  });
  it("says what a team gives, naming only the workspaces the viewer can open", async () => {
    const teamId = await newTeam(["Gus"]);
    expect((await addTeam("Owner", 1, teamId, "reviewer")).statusCode).toBe(
      201,
    );
    expect((await addTeam("Owner", 2, teamId, "contributor")).statusCode).toBe(
      201,
    );
    const reviewer = { id: roles["reviewer"], key: "reviewer", name: null };
    const contributor = {
      id: roles["contributor"],
      key: "contributor",
      name: null,
    };
    const named = [
      {
        workspace: {
          id: studio.id,
          number: 1,
          key: null,
          name: "Studio",
          archived: false,
        },
        role: reviewer,
      },
      {
        workspace: {
          id: promo.id,
          number: 2,
          key: null,
          name: "Promo",
          archived: false,
        },
        role: contributor,
      },
    ];
    const hidden = [
      { workspace: null, role: reviewer },
      { workspace: null, role: contributor },
    ];
    const read = async (who: Person) => {
      const response = await call(who, "GET", `/api/teams/${teamId}`);
      expect(response.statusCode).toBe(200);
      return response;
    };
    expect((await read("Owner")).json().workspaces).toEqual(named);
    // Gus opens both through the team itself.
    expect((await read("Gus")).json().workspaces).toEqual(named);
    // Hal is in workspace 0 only: neither is named, numbered or identified.
    expect(await opens("Hal", studio)).toBe(false);
    expect(await opens("Hal", promo)).toBe(false);
    const outsider = await read("Hal");
    expect(outsider.json().workspaces).toEqual(hidden);
    for (const secret of [studio.id, promo.id, "Studio", "Promo"]) {
      expect(outsider.body).not.toContain(secret);
    }

    // An archived team gives nothing, but keeps its rows for a restore.
    const archive = (archived: boolean) =>
      call("Owner", "PATCH", `/api/teams/${teamId}`, { archived });
    expect((await archive(true)).statusCode).toBe(200);
    expect((await read("Owner")).json().workspaces).toEqual(named);
    expect((await read("Gus")).json().workspaces).toEqual(hidden);
    expect((await archive(false)).statusCode).toBe(200);
    expect((await read("Gus")).json().workspaces).toEqual(named);
  });

  it("lists those who are there only through a team, with their teams", async () => {
    const teamId = await newTeam(["Hal"]);
    const name = (await call("Owner", "GET", `/api/teams/${teamId}`)).json()
      .team.name as string;
    expect((await addTeam("Owner", 2, teamId, "reviewer")).statusCode).toBe(
      201,
    );
    const person = async (who: Person) => {
      const response = await call("Owner", "GET", members(2));
      expect(response.statusCode).toBe(200);
      return (
        response.json().members as {
          userId: string;
          throughTeams: unknown[];
        }[]
      ).find(({ userId }) => userId === idOf(who));
    };
    expect(await person("Hal")).toEqual({
      userId: idOf("Hal"),
      name: "Hal",
      roleId: null,
      throughTeams: [{ teamId, name }],
      organizationRole: "member",
      canChange: false,
      canRemove: false,
    });
    expect((await person("Gus"))?.throughTeams).toHaveLength(1);

    // Added in their own right as well: both, and now theirs to change.
    const direct = await call("Owner", "POST", members(2), {
      userId: idOf("Hal"),
      roleId: roles["contributor"],
    });
    expect(direct.statusCode).toBe(201);
    expect(direct.json()).toEqual(
      expect.objectContaining({
        roleId: roles["contributor"],
        throughTeams: [{ teamId, name }],
        canChange: true,
        canRemove: true,
      }),
    );

    // An archived team brings no one.
    expect(
      (
        await call("Owner", "PATCH", `/api/teams/${teamId}`, {
          archived: true,
        })
      ).statusCode,
    ).toBe(200);
    expect((await person("Hal"))?.throughTeams).toEqual([]);
    expect(
      (await call("Owner", "DELETE", `${members(2)}/${idOf("Hal")}`))
        .statusCode,
    ).toBe(204);
    expect(await person("Hal")).toBeUndefined();
  });
});
