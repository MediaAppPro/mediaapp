// The routes for workspaces, their members, workspace roles and the access
// history (#105, PR 6): who may use each, the one refusal that never tells
// whether a workspace exists, the access history every change writes and
// who may read it, workspace 0 kept open, and every member kept in the only
// open workspace.
import {
  type Cache,
  defineModule,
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
} from "./testing.ts";

const PASSWORD = "correct horse battery";
const BASE = "/api/organizations/current";
const MANAGE_MEMBERS = "workspace.members.manage";
const NOT_MEMBER = JSON.stringify({
  code: "error.workspace.not_member",
  params: {},
});
const DENIED = JSON.stringify({ code: "error.permission.denied", params: {} });

/** A module with one permission of each scope. */
const notes = defineModule({
  id: "notes",
  permissions: [
    { key: "notes.read", scope: "organization", defaultRoles: ["member"] },
    {
      key: "notes.task.edit",
      scope: "workspace",
      defaultRoles: ["manager", "contributor"],
    },
    {
      key: "notes.task.approve",
      scope: "workspace",
      defaultRoles: ["manager"],
    },
  ],
});
const APPROVE = "notes.task.approve";
const EDIT = "notes.task.edit";

type Method = "GET" | "POST" | "PATCH" | "DELETE";

interface HistoryEntry {
  actorId: string | null;
  subjectType: string;
  subjectId: string;
  workspaceNumber: number | null;
  change: { action: string } & Record<string, unknown>;
}

describe("workspace, member and role routes", () => {
  let database: TestDatabase;
  let cache: Cache;
  let app: FastifyInstance;
  /** Owner of Alpha and of Beta. */
  let owner: string;
  let admin: string;
  /** A contributor in workspace 0 and in Studio: no right to manage. */
  let plain: string;
  /** Manager of Studio, and of Old, which is archived. */
  let manager: string;
  /** Manager of Promo only. */
  let otherManager: string;
  /** Owner of Beta, not a member of Alpha. */
  let outsider: string;
  const ids: Record<string, string> = {};
  let orgA: string;
  const roles: Record<string, string> = {};
  /** Numbers in Alpha. Beta never gets as many workspaces. */
  const PROMO = 1;
  const OLD = 2;
  const STUDIO = 3;
  const NOWHERE = 999;

  const db = () => database.client.db;

  const call = (
    method: Method,
    url: string,
    cookie: string,
    payload?: Record<string, unknown>,
  ) =>
    app.inject({
      method,
      url: `${BASE}${url}`,
      headers: { origin: TEST_ORIGIN, cookie },
      ...(payload === undefined ? {} : { payload }),
    });

  const userIdOf = async (cookie: string) => {
    const response = await app.inject({
      method: "GET",
      url: "/api/auth/get-session",
      headers: { cookie },
    });
    return response.json().user.id as string;
  };

  const invite = async (
    inviter: string,
    email: string,
    name: string,
    role: "owner" | "admin" | "member" = "member",
  ) => {
    const created = await call("POST", "/invitations", inviter, {
      email,
      role,
    });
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
    const cookie = cookiesFrom(joined.headers["set-cookie"]);
    ids[name] = await userIdOf(cookie);
    return cookie;
  };

  const select = async (cookie: string, orgId: string) => {
    const response = await app.inject({
      method: "POST",
      url: "/api/session/organization",
      headers: { origin: TEST_ORIGIN, cookie },
      payload: { orgId },
    });
    expect(response.statusCode).toBe(204);
  };

  /** The rows of `query`, read acting for the whole organization. */
  const asCore = <T extends Record<string, unknown>>(
    orgId: string,
    query: ReturnType<typeof sql>,
  ) =>
    withOrgContext(db(), orgId, async (tx) => {
      await tx.execute(sql`select set_config('app.whole_org', 'on', true)`);
      return (await tx.execute<T>(query)).rows;
    });

  const membersOf = async (number: number) => {
    const response = await call("GET", `/workspaces/${number}/members`, owner);
    expect(response.statusCode).toBe(200);
    return response.json().members as {
      userId: string;
      roleId: string;
      organizationRole: string;
    }[];
  };

  const history = async (cookie: string, query = "") => {
    const response = await call("GET", `/access-history${query}`, cookie);
    expect(response.statusCode).toBe(200);
    return response.json().entries as HistoryEntry[];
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
    owner = cookiesFrom(setup.headers["set-cookie"]);
    orgA = setup.json().orgId;
    ids["Owner"] = setup.json().userId;

    // Beta, owned by someone who is not in Alpha.
    const second = await app.inject({
      method: "POST",
      url: "/api/organizations",
      headers: { origin: TEST_ORIGIN, cookie: owner },
      payload: { name: "Beta", slug: "beta" },
    });
    expect(second.statusCode).toBe(201);
    await select(owner, second.json().orgId);
    outsider = await invite(owner, "outsider@example.com", "Outsider", "owner");
    await select(owner, orgA);

    // With one workspace, everyone joins it as contributor.
    admin = await invite(owner, "admin@example.com", "Admin", "admin");
    plain = await invite(owner, "plain@example.com", "Plain");
    manager = await invite(owner, "manager@example.com", "Manager");
    otherManager = await invite(owner, "other@example.com", "Other");

    const listed = await call("GET", "/workspace-roles", owner);
    expect(listed.statusCode).toBe(200);
    for (const role of listed.json().roles as { id: string; key: string }[]) {
      roles[role.key] = role.id;
    }

    for (const [name, number] of [
      ["Promo", PROMO],
      ["Old", OLD],
      ["Studio", STUDIO],
    ] as const) {
      const created = await call("POST", "/workspaces", owner, { name });
      expect(created.statusCode).toBe(201);
      expect(created.json()).toMatchObject({ number, name, archived: false });
    }
    const add = async (number: number, user: string, role: string) => {
      const response = await call(
        "POST",
        `/workspaces/${number}/members`,
        owner,
        { userId: ids[user], roleId: roles[role] },
      );
      expect(response.statusCode).toBe(201);
    };
    await add(STUDIO, "Manager", "manager");
    await add(STUDIO, "Plain", "contributor");
    await add(PROMO, "Other", "manager");
    await add(OLD, "Manager", "manager");
    const archived = await call("PATCH", `/workspaces/${OLD}`, owner, {
      archived: true,
    });
    expect(archived.statusCode).toBe(200);
    expect(archived.json()).toMatchObject({ number: OLD, archived: true });
  });

  afterAll(async () => {
    await app.close();
    cache.disconnect();
    await database.drop();
  });

  it("counts each role's holders once per person, archived workspaces too", async () => {
    const listed = await call("GET", "/workspace-roles", owner);
    expect(listed.statusCode).toBe(200);
    const holders = Object.fromEntries(
      (listed.json().roles as { key: string; holders: number }[]).map(
        ({ key, holders: count }) => [key, count],
      ),
    );
    // Manager in Studio and the archived Old, Other in Promo; everyone in
    // workspace 0 as contributor, Plain in Studio too; no reviewer.
    expect(holders).toEqual({ manager: 2, contributor: 5, reviewer: 0 });
    const reviewer = await call(
      "PATCH",
      `/workspace-roles/${roles["reviewer"]}/permissions`,
      owner,
      { grant: [] },
    );
    expect(reviewer.json()).toMatchObject({ holders: 0 });
  });

  describe("the one refusal for a workspace", () => {
    /**
     * Who may not act on the workspace, and the member each case aims at:
     * every case must get the same answer as a number that names nothing.
     */
    const cases = () =>
      [
        ["a member without the permission", plain, STUDIO, "Plain"],
        ["a member of workspace 0 without the permission", plain, 0, "Plain"],
        ["a manager of another workspace", otherManager, STUDIO, "Plain"],
        ["another organization's owner", outsider, STUDIO, "Plain"],
        ["the manager of an archived workspace", manager, OLD, "Manager"],
        ["anyone, for a number that names nothing", manager, NOWHERE, "Plain"],
      ] as const;

    const routes: [
      string,
      (
        cookie: string,
        number: number,
        member: string,
      ) => Promise<{
        statusCode: number;
        body: string;
      }>,
    ][] = [
      [
        "renaming or archiving a workspace",
        (cookie, number) =>
          call("PATCH", `/workspaces/${number}`, cookie, {
            name: "Taken over",
            archived: true,
          }),
      ],
      [
        "listing its members",
        (cookie, number) =>
          call("GET", `/workspaces/${number}/members`, cookie),
      ],
      [
        "adding a member",
        (cookie, number) =>
          call("POST", `/workspaces/${number}/members`, cookie, {
            userId: ids["Admin"],
            roleId: roles["manager"],
          }),
      ],
      [
        "changing a member's role",
        (cookie, number, member) =>
          call(
            "PATCH",
            `/workspaces/${number}/members/${ids[member]}`,
            cookie,
            {
              roleId: roles["reviewer"],
            },
          ),
      ],
      [
        "removing a member",
        (cookie, number, member) =>
          call(
            "DELETE",
            `/workspaces/${number}/members/${ids[member]}`,
            cookie,
          ),
      ],
      [
        "reading its history",
        (cookie, number) =>
          call("GET", `/workspaces/${number}/history`, cookie),
      ],
    ];

    for (const [route, send] of routes) {
      it(`gives every caller who may not, ${route}, the same answer`, async () => {
        const before = await asCore<{ n: string }>(
          orgA,
          sql`select (select count(*) from core.access_history)::text ||
                     (select string_agg(workspace_id::text || user_id::text || role_id::text, ',' order by workspace_id, user_id) from core.workspace_members) ||
                     (select string_agg(coalesce(name, '') || coalesce(archived_at::text, ''), ',' order by number) from core.workspaces) as n`,
        );
        for (const [, cookie, number, member] of cases()) {
          const response = await send(cookie, number, member);
          expect({ status: response.statusCode, body: response.body }).toEqual({
            status: 403,
            body: NOT_MEMBER,
          });
        }
        const after = await asCore<{ n: string }>(
          orgA,
          sql`select (select count(*) from core.access_history)::text ||
                     (select string_agg(workspace_id::text || user_id::text || role_id::text, ',' order by workspace_id, user_id) from core.workspace_members) ||
                     (select string_agg(coalesce(name, '') || coalesce(archived_at::text, ''), ',' order by number) from core.workspaces) as n`,
        );
        expect(after).toEqual(before);
      });
    }

    it("refuses an address whose number is not a number as an invalid request", async () => {
      for (const path of ["/workspaces/-1/members", "/workspaces/x/members"]) {
        const response = await call("GET", path, manager);
        expect(response.statusCode).toBe(400);
        expect(response.json().code).toBe("error.request.invalid");
      }
    });
  });

  describe("owner and admin routes", () => {
    const memberCookies = () => [plain, manager, otherManager];

    const adminRoutes: [string, (cookie: string) => ReturnType<typeof call>][] =
      [
        ["listing workspaces", (c) => call("GET", "/workspaces", c)],
        [
          "creating a workspace",
          (c) => call("POST", "/workspaces", c, { name: "Mine" }),
        ],
        ["listing roles", (c) => call("GET", "/workspace-roles", c)],
        [
          "creating a role",
          (c) => call("POST", "/workspace-roles", c, { name: "Mine" }),
        ],
        [
          "renaming or archiving a role",
          (c) =>
            call("PATCH", `/workspace-roles/${roles["reviewer"]}`, c, {
              name: "Mine",
              archived: true,
            }),
        ],
        [
          "changing a role's permissions",
          (c) =>
            call(
              "PATCH",
              `/workspace-roles/${roles["reviewer"]}/permissions`,
              c,
              {
                grant: [MANAGE_MEMBERS],
              },
            ),
        ],
        [
          "reading the access history",
          (c) => call("GET", "/access-history", c),
        ],
      ];

    for (const [route, send] of adminRoutes) {
      it(`refuses a member, a manager and the manager of another workspace ${route}`, async () => {
        for (const cookie of memberCookies()) {
          const response = await send(cookie);
          expect({ status: response.statusCode, body: response.body }).toEqual({
            status: 403,
            body: DENIED,
          });
        }
      });
    }

    it("lists every workspace, archived ones too, to an owner or admin", async () => {
      for (const cookie of [owner, admin]) {
        const response = await call("GET", "/workspaces", cookie);
        expect(response.statusCode).toBe(200);
        const listed = response.json().workspaces as {
          number: number;
          archived: boolean;
        }[];
        expect(listed.map(({ number }) => number)).toEqual([0, 1, 2, 3]);
        expect(listed.find(({ number }) => number === OLD)?.archived).toBe(
          true,
        );
      }
    });

    it("shows another organization's owner only their own workspaces and roles", async () => {
      const response = await call("GET", "/workspaces", outsider);
      expect(response.json().workspaces).toEqual([
        expect.objectContaining({ number: 0, key: "default", name: null }),
      ]);
      const own = await call("GET", "/workspace-roles", outsider);
      const theirs = (own.json().roles as { id: string }[]).map(({ id }) => id);
      expect(theirs).not.toContain(roles["manager"]);
      // A role of Alpha is not found, exactly as an id that names nothing.
      const foreign = await call(
        "PATCH",
        `/workspace-roles/${roles["reviewer"]}`,
        outsider,
        { name: "Taken over" },
      );
      const nowhere = await call(
        "PATCH",
        "/workspace-roles/00000000-0000-4000-8000-000000000000",
        outsider,
        { name: "Taken over" },
      );
      expect(foreign.statusCode).toBe(404);
      expect(foreign.body).toBe(nowhere.body);
      expect(foreign.json().code).toBe("error.workspace_role.not_found");
      const grant = await call(
        "PATCH",
        `/workspace-roles/${roles["reviewer"]}/permissions`,
        outsider,
        { grant: [MANAGE_MEMBERS] },
      );
      expect(grant.statusCode).toBe(404);
      const entries = await history(outsider, `?workspace=${STUDIO}`);
      expect(entries).toEqual([]);
    });

    it("renames a workspace, workspace 0 too, and records it", async () => {
      const renamed = await call("PATCH", "/workspaces/0", admin, {
        name: "Channel",
      });
      expect(renamed.statusCode).toBe(200);
      expect(renamed.json()).toMatchObject({
        number: 0,
        key: "default",
        name: "Channel",
        archived: false,
      });
      const [entry] = await history(owner, "?workspace=0&limit=1");
      expect(entry).toMatchObject({
        actorId: ids["Admin"],
        subjectType: "workspace",
        workspaceNumber: 0,
        change: { action: "workspace.renamed", from: null, to: "Channel" },
      });
    });

    it("refuses a name another workspace has", async () => {
      const response = await call("PATCH", `/workspaces/${PROMO}`, owner, {
        name: "studio",
      });
      expect(response.statusCode).toBe(409);
      expect(response.json().code).toBe("error.workspace.name_taken");
    });

    it("never archives workspace 0, and the database refuses it too", async () => {
      const response = await call("PATCH", "/workspaces/0", owner, {
        archived: true,
      });
      expect(response.statusCode).toBe(409);
      expect(response.json()).toEqual({
        code: "error.workspace.main_kept",
        params: {},
      });
      await expect(
        asCore(
          orgA,
          sql`update core.workspaces set archived_at = now() where org_id = ${orgA} and number = 0`,
        ),
      ).rejects.toThrow();
      const [main] = await asCore<{ archived: boolean }>(
        orgA,
        sql`select archived_at is not null as archived from core.workspaces where org_id = ${orgA} and number = 0`,
      );
      expect(main?.archived).toBe(false);
    });

    it("records creating and archiving a workspace, with its actor", async () => {
      const created = await call("POST", "/workspaces", admin, {
        name: "Short-lived",
      });
      expect(created.statusCode).toBe(201);
      const { number } = created.json() as { number: number };
      const archived = await call("PATCH", `/workspaces/${number}`, admin, {
        archived: true,
      });
      expect(archived.json().archived).toBe(true);
      const restored = await call("PATCH", `/workspaces/${number}`, admin, {
        archived: false,
      });
      expect(restored.json().archived).toBe(false);
      const entries = await history(owner, `?workspace=${number}`);
      expect(
        entries.map(({ change, actorId }) => [change.action, actorId]),
      ).toEqual([
        ["workspace.restored", ids["Admin"]],
        ["workspace.archived", ids["Admin"]],
        ["workspace.created", ids["Admin"]],
      ]);
      await call("PATCH", `/workspaces/${number}`, admin, { archived: true });
    });
  });

  describe("managing a workspace's members", () => {
    it("lets its manager list, add, change and remove members, each recorded", async () => {
      const listed = await call(
        "GET",
        `/workspaces/${STUDIO}/members`,
        manager,
      );
      expect(listed.statusCode).toBe(200);
      const body = listed.json() as {
        members: { userId: string; name: string; organizationRole: string }[];
        roles: { id: string }[];
      };
      expect(body.members.map(({ name }) => name)).toEqual([
        "Manager",
        "Plain",
      ]);
      expect(body.roles.map(({ id }) => id)).toContain(roles["reviewer"]);

      const added = await call(
        "POST",
        `/workspaces/${STUDIO}/members`,
        manager,
        {
          userId: ids["Admin"],
          roleId: roles["reviewer"],
        },
      );
      expect(added.statusCode).toBe(201);
      expect(added.json()).toEqual({
        userId: ids["Admin"],
        name: "Admin",
        roleId: roles["reviewer"],
        throughTeams: [],
        organizationRole: "admin",
        canChange: true,
        canRemove: true,
      });
      const again = await call(
        "POST",
        `/workspaces/${STUDIO}/members`,
        manager,
        {
          userId: ids["Admin"],
          roleId: roles["reviewer"],
        },
      );
      expect(again.statusCode).toBe(409);
      expect(again.json().code).toBe("error.workspace.member_exists");

      const changed = await call(
        "PATCH",
        `/workspaces/${STUDIO}/members/${ids["Admin"]}`,
        manager,
        { roleId: roles["manager"] },
      );
      expect(changed.statusCode).toBe(200);
      expect(changed.json().roleId).toBe(roles["manager"]);

      const removed = await call(
        "DELETE",
        `/workspaces/${STUDIO}/members/${ids["Admin"]}`,
        manager,
      );
      expect(removed.statusCode).toBe(204);

      const slice = await call("GET", `/workspaces/${STUDIO}/history`, manager);
      expect(slice.statusCode).toBe(200);
      const entries = slice.json().entries as HistoryEntry[];
      expect(
        entries.slice(0, 3).map(({ actorId, change }) => [actorId, change]),
      ).toEqual([
        [
          ids["Manager"],
          {
            action: "member.removed",
            userId: ids["Admin"],
            roleId: roles["manager"],
          },
        ],
        [
          ids["Manager"],
          {
            action: "member.role_changed",
            userId: ids["Admin"],
            from: roles["reviewer"],
            to: roles["manager"],
          },
        ],
        [
          ids["Manager"],
          {
            action: "member.added",
            userId: ids["Admin"],
            roleId: roles["reviewer"],
          },
        ],
      ]);
      // Only Studio's slice, and only Studio's number.
      expect(
        new Set(entries.map(({ workspaceNumber }) => workspaceNumber)),
      ).toEqual(new Set([STUDIO]));
    });

    it("pages through the history", async () => {
      const first = await call(
        "GET",
        `/workspaces/${STUDIO}/history?limit=1`,
        manager,
      );
      const { entries, nextCursor } = first.json() as {
        entries: { id: string }[];
        nextCursor: string;
      };
      expect(entries).toHaveLength(1);
      const second = await call(
        "GET",
        `/workspaces/${STUDIO}/history?limit=1&cursor=${encodeURIComponent(nextCursor)}`,
        manager,
      );
      expect(second.json().entries[0].id).not.toBe(entries[0]?.id);
    });

    it("lets an owner or admin manage any workspace's members without being in it", async () => {
      const added = await call("POST", `/workspaces/${PROMO}/members`, admin, {
        userId: ids["Plain"],
        roleId: roles["reviewer"],
      });
      expect(added.statusCode).toBe(201);
      const removed = await call(
        "DELETE",
        `/workspaces/${PROMO}/members/${ids["Plain"]}`,
        owner,
      );
      expect(removed.statusCode).toBe(204);
      const slice = await call("GET", `/workspaces/${OLD}/history`, owner);
      expect(slice.statusCode).toBe(200);
    });

    it("refuses someone outside the organization, an unknown role and an archived one", async () => {
      const outside = await call(
        "POST",
        `/workspaces/${STUDIO}/members`,
        owner,
        {
          userId: ids["Outsider"],
          roleId: roles["reviewer"],
        },
      );
      expect(outside.statusCode).toBe(404);
      expect(outside.json().code).toBe("error.organization.member_not_found");
      const unknown = await call(
        "POST",
        `/workspaces/${STUDIO}/members`,
        owner,
        {
          userId: ids["Admin"],
          roleId: "00000000-0000-4000-8000-000000000000",
        },
      );
      expect(unknown.statusCode).toBe(404);
      expect(unknown.json().code).toBe("error.workspace_role.not_found");
      const role = await call("POST", "/workspace-roles", owner, {
        name: "Retired",
      });
      await call("PATCH", `/workspace-roles/${role.json().id}`, owner, {
        archived: true,
      });
      const archived = await call(
        "POST",
        `/workspaces/${STUDIO}/members`,
        owner,
        {
          userId: ids["Admin"],
          roleId: role.json().id,
        },
      );
      expect(archived.statusCode).toBe(409);
      expect(archived.json().code).toBe("error.workspace_role.archived");
    });

    it("answers a person not in the workspace with member_not_found", async () => {
      const response = await call(
        "PATCH",
        `/workspaces/${STUDIO}/members/${ids["Other"]}`,
        manager,
        { roleId: roles["reviewer"] },
      );
      expect(response.statusCode).toBe(404);
      expect(response.json().code).toBe("error.workspace.member_not_found");
    });

    it("shows owners and admins by their organization role", async () => {
      const members = await membersOf(0);
      expect(
        members.find(({ userId }) => userId === ids["Owner"])?.organizationRole,
      ).toBe("owner");
      expect(
        members.find(({ userId }) => userId === ids["Admin"])?.organizationRole,
      ).toBe("admin");
    });
  });

  describe("workspace roles", () => {
    it("creates a role as a copy of another, renames it and records both", async () => {
      const created = await call("POST", "/workspace-roles", owner, {
        name: "Lead",
        copyFrom: roles["manager"],
      });
      expect(created.statusCode).toBe(201);
      const role = created.json() as {
        id: string;
        key: null;
        name: string;
        permissions: string[];
      };
      expect(role).toMatchObject({ key: null, name: "Lead", archived: false });
      expect(role.permissions).toEqual([APPROVE, EDIT, MANAGE_MEMBERS]);
      const renamed = await call(
        "PATCH",
        `/workspace-roles/${role.id}`,
        admin,
        {
          name: "Team lead",
        },
      );
      expect(renamed.json().name).toBe("Team lead");
      const entries = await history(owner, `?role=${role.id}`);
      expect(entries.map(({ actorId, change }) => [actorId, change])).toEqual([
        [
          ids["Admin"],
          { action: "role.renamed", from: "Lead", to: "Team lead" },
        ],
        [
          ids["Owner"],
          {
            action: "role.created",
            name: "Lead",
            copiedFrom: roles["manager"],
            permissions: [APPROVE, EDIT, MANAGE_MEMBERS],
          },
        ],
      ]);
    });

    it("refuses a role name already taken", async () => {
      const response = await call("POST", "/workspace-roles", owner, {
        name: "team LEAD",
      });
      expect(response.statusCode).toBe(409);
      expect(response.json().code).toBe("error.workspace_role.name_taken");
    });

    it("lists the declared workspace-scoped permissions by module", async () => {
      const response = await call("GET", "/workspace-roles", admin);
      expect(response.json().permissions).toEqual([
        { key: MANAGE_MEMBERS, moduleId: "core" },
        { key: "notes.task.edit", moduleId: "notes" },
        { key: APPROVE, moduleId: "notes" },
      ]);
    });

    it("grants and revokes declared workspace-scoped permissions, and records it", async () => {
      const response = await call(
        "PATCH",
        `/workspace-roles/${roles["reviewer"]}/permissions`,
        owner,
        { grant: ["notes.task.edit"] },
      );
      expect(response.statusCode).toBe(200);
      expect(response.json().permissions).toEqual(["notes.task.edit"]);
      const revoked = await call(
        "PATCH",
        `/workspace-roles/${roles["reviewer"]}/permissions`,
        admin,
        { revoke: ["notes.task.edit"] },
      );
      expect(revoked.json().permissions).toEqual([]);
      const [last, first] = await history(owner, `?role=${roles["reviewer"]}`);
      expect(last).toMatchObject({
        actorId: ids["Admin"],
        change: {
          action: "permissions.changed",
          granted: [],
          revoked: ["notes.task.edit"],
        },
      });
      expect(first).toMatchObject({
        actorId: ids["Owner"],
        change: { granted: ["notes.task.edit"], revoked: [] },
      });
    });

    it("refuses any key that is not a declared workspace-scoped permission", async () => {
      for (const body of [
        { grant: ["notes.read"] },
        { grant: ["items.read"] },
        { grant: ["made.up.key", MANAGE_MEMBERS] },
        { revoke: ["made.up.key"] },
      ]) {
        const response = await call(
          "PATCH",
          `/workspace-roles/${roles["reviewer"]}/permissions`,
          owner,
          body,
        );
        expect(response.statusCode).toBe(400);
        expect(response.json().code).toBe(
          "error.workspace_role.permission_unknown",
        );
      }
      const [role] = await asCore<{ permissions: string[] }>(
        orgA,
        sql`select coalesce(array_agg(permission), '{}') as permissions from core.workspace_role_permissions where role_id = ${roles["reviewer"]}`,
      );
      expect(role?.permissions).toEqual([]);
    });

    it("refuses archiving a role someone holds, or the contributor role", async () => {
      const held = await call(
        "PATCH",
        `/workspace-roles/${roles["manager"]}`,
        owner,
        {
          archived: true,
        },
      );
      expect(held.statusCode).toBe(409);
      expect(held.json().code).toBe("error.workspace_role.in_use");
      const contributor = await call(
        "PATCH",
        `/workspace-roles/${roles["contributor"]}`,
        owner,
        { archived: true },
      );
      expect(contributor.statusCode).toBe(409);
      expect(contributor.json().code).toBe("error.workspace_role.required");
    });
  });

  describe("the access history", () => {
    it("shows owners and admins every change, newest first", async () => {
      const entries = await history(admin, "?limit=100");
      expect(entries.length).toBeGreaterThan(5);
      const actions = new Set(entries.map(({ change }) => change.action));
      for (const action of [
        "workspace.created",
        "workspace.archived",
        "member.added",
        "member.removed",
        "role.created",
        "permissions.changed",
      ]) {
        expect(actions).toContain(action);
      }
    });

    it("lets a manager read their workspace's slice only", async () => {
      expect((await call("GET", "/access-history", manager)).body).toBe(DENIED);
      const own = await call("GET", `/workspaces/${STUDIO}/history`, manager);
      expect(own.statusCode).toBe(200);
      const other = await call("GET", `/workspaces/${PROMO}/history`, manager);
      expect(other.body).toBe(NOT_MEMBER);
    });
  });

  describe("with one open workspace", () => {
    let beta: string;
    let solo: string;
    /** Solo, who manages workspace 0 of Beta without being an owner or admin. */
    let soloCookie: string;

    /** `canRemove` of each member of Beta's workspace 0, as `cookie` sees it. */
    const removable = async (cookie: string) => {
      const response = await call("GET", "/workspaces/0/members", cookie);
      expect(response.statusCode).toBe(200);
      const members = response.json().members as {
        userId: string;
        canRemove: boolean;
      }[];
      return Object.fromEntries(
        members.map(({ userId, canRemove }) => [userId, canRemove]),
      );
    };

    beforeAll(async () => {
      const response = await app.inject({
        method: "GET",
        url: "/api/organizations/current",
        headers: { cookie: outsider },
      });
      beta = response.json().orgId;
      soloCookie = await invite(outsider, "solo@example.com", "Solo");
      solo = ids["Solo"] ?? "";
      const [managerRole] = await asCore<{ id: string }>(
        beta,
        sql`select id from core.workspace_roles where org_id = ${beta} and key = 'manager'`,
      );
      const promoted = await call(
        "PATCH",
        `/workspaces/0/members/${solo}`,
        outsider,
        { roleId: managerRole?.id },
      );
      expect(promoted.statusCode).toBe(200);
    });

    it("tells every caller that no one can be removed, themselves included", async () => {
      // Beta's owners and Solo, each seeing their own row too.
      const everyone = {
        [ids["Owner"] ?? ""]: false,
        [ids["Outsider"] ?? ""]: false,
        [solo]: false,
      };
      expect(await removable(outsider)).toEqual(everyone);
      expect(await removable(soloCookie)).toEqual(everyone);
      const left = await call(
        "DELETE",
        `/workspaces/0/members/${solo}`,
        soloCookie,
      );
      expect(left.json().code).toBe("error.workspace.only_workspace");
    });

    it("keeps every member in it: removing one is refused", async () => {
      const response = await call(
        "DELETE",
        `/workspaces/0/members/${solo}`,
        outsider,
      );
      expect(response.statusCode).toBe(409);
      expect(response.json()).toEqual({
        code: "error.workspace.only_workspace",
        params: {},
      });
      const [kept] = await asCore<{ n: number }>(
        beta,
        sql`select count(*)::int as n from core.workspace_members where org_id = ${beta} and user_id = ${solo}`,
      );
      expect(kept?.n).toBe(1);
    });

    it("adds everyone not yet in it when archiving brings it back to one", async () => {
      const created = await call("POST", "/workspaces", outsider, {
        name: "Second",
      });
      expect(created.json().number).toBe(1);
      // With two open workspaces, a new member joins none; then only the
      // second.
      await invite(outsider, "late@example.com", "Late");
      const added = await call("POST", "/workspaces/1/members", outsider, {
        userId: ids["Late"],
        roleId: (
          await asCore<{ id: string }>(
            beta,
            sql`select id from core.workspace_roles where org_id = ${beta} and key = 'reviewer'`,
          )
        )[0]?.id,
      });
      expect(added.statusCode).toBe(201);
      // With two open, the usual rules apply again: the owners hold the
      // contributor role there, which is within Solo's as manager.
      const open = {
        [ids["Owner"] ?? ""]: true,
        [ids["Outsider"] ?? ""]: true,
        [solo]: true,
      };
      expect(await removable(outsider)).toEqual(open);
      expect(await removable(soloCookie)).toEqual(open);
      // With two open, removing from workspace 0 works.
      const left = await call(
        "DELETE",
        `/workspaces/0/members/${solo}`,
        outsider,
      );
      expect(left.statusCode).toBe(204);

      const archived = await call("PATCH", "/workspaces/1", outsider, {
        archived: true,
      });
      expect(archived.statusCode).toBe(200);
      const rows = await asCore<{ user_id: string; key: string }>(
        beta,
        sql`select m.user_id, r.key from core.workspace_members m
              join core.workspaces w on w.org_id = m.org_id and w.id = m.workspace_id
              join core.workspace_roles r on r.org_id = m.org_id and r.id = m.role_id
             where m.org_id = ${beta} and w.number = 0 and m.user_id in (${ids["Late"]}, ${solo})
             order by m.user_id`,
      );
      expect(rows).toHaveLength(2);
      expect(new Set(rows.map(({ key }) => key))).toEqual(
        new Set(["contributor"]),
      );
      // An archived second workspace does not count: no one is removable.
      const stay = await removable(outsider);
      expect(Object.keys(stay)).toHaveLength(4);
      expect(Object.values(stay).every((canRemove) => !canRemove)).toBe(true);
      const entries = await history(outsider, "?workspace=0&limit=3");
      expect(
        entries
          .filter(({ change }) => change.action === "member.added")
          .map(({ actorId, change }) => [actorId, change["userId"]])
          .sort(),
      ).toEqual(
        [
          [ids["Outsider"], ids["Late"]],
          [ids["Outsider"], solo],
        ].sort(),
      );

      // Archived workspaces do not count: their members may be removed.
      const fromArchived = await call(
        "DELETE",
        `/workspaces/1/members/${ids["Late"]}`,
        outsider,
      );
      expect(fromArchived.statusCode).toBe(204);
      const again = await call(
        "DELETE",
        `/workspaces/0/members/${solo}`,
        outsider,
      );
      expect(again.json().code).toBe("error.workspace.only_workspace");
    });
  });

  describe("what a manager below owner and admin may do (#119)", () => {
    /** Plain is a reviewer here, and reviewers hold the right to manage. */
    let lab: number;
    const OWN_ROLE = JSON.stringify({
      code: "error.workspace.own_role",
      params: {},
    });
    const NOT_ALLOWED = JSON.stringify({
      code: "error.workspace.role_not_allowed",
      params: {},
    });

    const members = (cookie: string) =>
      call("GET", `/workspaces/${lab}/members`, cookie);
    const add = (cookie: string, user: string, role: string) =>
      call("POST", `/workspaces/${lab}/members`, cookie, {
        userId: ids[user],
        roleId: roles[role],
      });
    const change = (cookie: string, user: string, role: string) =>
      call("PATCH", `/workspaces/${lab}/members/${ids[user]}`, cookie, {
        roleId: roles[role],
      });
    const remove = (cookie: string, user: string) =>
      call("DELETE", `/workspaces/${lab}/members/${ids[user]}`, cookie);
    const snapshot = () =>
      asCore<{ n: string }>(
        orgA,
        sql`select (select count(*) from core.access_history)::text ||
                   (select string_agg(user_id::text || role_id::text, ',' order by user_id)
                      from core.workspace_members m
                      join core.workspaces w on w.org_id = m.org_id and w.id = m.workspace_id
                     where w.org_id = ${orgA} and w.number = ${lab}) as n`,
      );

    beforeAll(async () => {
      const created = await call("POST", "/workspaces", owner, { name: "Lab" });
      expect(created.statusCode).toBe(201);
      lab = created.json().number;
      expect((await add(owner, "Plain", "reviewer")).statusCode).toBe(201);
      expect((await add(owner, "Manager", "manager")).statusCode).toBe(201);
      // Reviewers may manage members and edit tasks; managers also approve.
      const granted = await call(
        "PATCH",
        `/workspace-roles/${roles["reviewer"]}/permissions`,
        owner,
        { grant: [MANAGE_MEMBERS, EDIT] },
      );
      expect(granted.json().permissions).toEqual([EDIT, MANAGE_MEMBERS]);
    });

    it("tells the page which roles the caller may give and whom they may change", async () => {
      const own = (await members(plain)).json() as {
        members: { userId: string; canChange: boolean; canRemove: boolean }[];
        assignableRoleIds: string[];
      };
      expect(own.assignableRoleIds).toContain(roles["contributor"]);
      expect(own.assignableRoleIds).toContain(roles["reviewer"]);
      expect(own.assignableRoleIds).not.toContain(roles["manager"]);
      const flags = (user: string) =>
        own.members.find(({ userId }) => userId === ids[user]);
      expect(flags("Plain")).toMatchObject({
        canChange: false,
        canRemove: true,
      });
      expect(flags("Manager")).toMatchObject({
        canChange: false,
        canRemove: false,
      });

      const asAdmin = (await members(admin)).json() as typeof own;
      expect(asAdmin.assignableRoleIds).toContain(roles["manager"]);
      expect(
        asAdmin.members.every(
          ({ canChange, canRemove }) => canChange && canRemove,
        ),
      ).toBe(true);
    });

    it("refuses a reviewer changing their own role, to manager or any other", async () => {
      const before = await snapshot();
      for (const role of ["manager", "contributor", "reviewer"]) {
        expect((await change(plain, "Plain", role)).body).toBe(OWN_ROLE);
      }
      expect((await change(plain, "Plain", "manager")).statusCode).toBe(403);
      expect(await snapshot()).toEqual(before);
    });

    it("refuses a reviewer giving manager to someone else", async () => {
      const before = await snapshot();
      const added = await add(plain, "Other", "manager");
      expect({ status: added.statusCode, body: added.body }).toEqual({
        status: 403,
        body: NOT_ALLOWED,
      });
      expect(await snapshot()).toEqual(before);
    });

    it("lets a reviewer add, change and remove a contributor or reviewer their role covers", async () => {
      expect((await add(plain, "Other", "contributor")).statusCode).toBe(201);
      const promoted = await change(plain, "Other", "manager");
      expect({ status: promoted.statusCode, body: promoted.body }).toEqual({
        status: 403,
        body: NOT_ALLOWED,
      });
      const changed = await change(plain, "Other", "reviewer");
      expect(changed.statusCode).toBe(200);
      expect(changed.json()).toMatchObject({
        roleId: roles["reviewer"],
        canChange: true,
        canRemove: true,
      });
      expect((await remove(plain, "Other")).statusCode).toBe(204);
    });

    it("refuses a reviewer demoting or removing a manager", async () => {
      const before = await snapshot();
      for (const response of [
        await change(plain, "Manager", "contributor"),
        await change(plain, "Manager", "reviewer"),
        await remove(plain, "Manager"),
      ]) {
        expect({ status: response.statusCode, body: response.body }).toEqual({
          status: 403,
          body: NOT_ALLOWED,
        });
      }
      expect(await snapshot()).toEqual(before);
    });

    it("lets an admin do all of it, to themselves too", async () => {
      expect((await change(admin, "Manager", "contributor")).statusCode).toBe(
        200,
      );
      expect((await change(admin, "Manager", "manager")).statusCode).toBe(200);
      expect((await add(admin, "Other", "manager")).statusCode).toBe(201);
      expect((await change(admin, "Other", "contributor")).statusCode).toBe(
        200,
      );
      expect((await remove(admin, "Other")).statusCode).toBe(204);
      expect((await add(admin, "Admin", "manager")).statusCode).toBe(201);
      expect((await change(admin, "Admin", "reviewer")).statusCode).toBe(200);
      expect((await remove(admin, "Admin")).statusCode).toBe(204);
    });

    it("refuses a role the caller could give a moment ago once their role loses a permission", async () => {
      expect((await add(plain, "Other", "contributor")).statusCode).toBe(201);
      expect((await remove(plain, "Other")).statusCode).toBe(204);
      const revoked = await call(
        "PATCH",
        `/workspace-roles/${roles["reviewer"]}/permissions`,
        admin,
        { revoke: [EDIT] },
      );
      expect(revoked.json().permissions).toEqual([MANAGE_MEMBERS]);
      expect((await add(plain, "Other", "contributor")).body).toBe(NOT_ALLOWED);
      const listed = (await members(plain)).json() as {
        assignableRoleIds: string[];
      };
      expect(listed.assignableRoleIds).not.toContain(roles["contributor"]);
      expect(listed.assignableRoleIds).toContain(roles["reviewer"]);
    });

    it("still lets a reviewer remove themselves", async () => {
      expect((await remove(plain, "Plain")).statusCode).toBe(204);
      expect((await members(plain)).body).toBe(NOT_MEMBER);
    });
  });
});
