// The workspace a request works in (#105, PR 4; module contract, section
// 20): the header guard, `ctx.workspace`, `ctx.can(permission, { workspace })`
// reading stored role permissions, the workspace in events and jobs, the
// bootstrap response, and a member who belongs to no workspace.
import { randomBytes } from "node:crypto";
import {
  type Cache,
  type ModuleRuntime,
  type ModuleWorkspace,
  type RuntimeLogger,
  countParkedJobs,
  createModuleContext,
  createModuleRuntime,
  createQueueConnection,
  createWorkspace,
  defineModule,
  moduleContext,
  openSetup,
  setModuleEnabled,
  setRolePermissions,
  syncMultiTenant,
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
  serviceUrls,
} from "./testing.ts";

const PASSWORD = "correct horse battery";
const EDIT = "notes.task.edit";
const APPROVE = "notes.task.approve";
const BOARD = "tasks.board.read";
const MANAGE_MEMBERS = "workspace.members.manage";

/** What the handlers of `notes` saw, newest last. */
const seen: { kind: string; workspace: ModuleWorkspace | null }[] = [];

const notes = defineModule({
  id: "notes",
  provides: { "note-taking": () => ({}) },
  permissions: [
    { key: "notes.read", scope: "organization", defaultRoles: ["member"] },
    {
      key: EDIT,
      scope: "workspace",
      defaultRoles: ["manager", "contributor"],
    },
    { key: APPROVE, scope: "workspace", defaultRoles: ["manager"] },
  ],
  events: {
    emits: ["note-taking.note.created"],
    subscribes: {
      "note-taking.note.created": (ctx) => {
        seen.push({ kind: "event", workspace: ctx.workspace ?? null });
      },
    },
  },
  jobs: {
    "notes.sync": {
      whenDisabled: "resume",
      run: (ctx) => {
        seen.push({ kind: "job", workspace: ctx.workspace ?? null });
      },
    },
  },
  routes: async (app: FastifyInstance) => {
    // Organization-level: works with or without a workspace.
    app.get("/context", async (request) => ({
      workspace: moduleContext(request).workspace ?? null,
    }));
    // Workspace-level: refused when the request names no workspace.
    app.get(
      "/board",
      { config: { workspace: "required" } },
      async (request) => ({
        workspace: moduleContext(request).workspace ?? null,
      }),
    );
    app.get<{ Querystring: { permission: string; workspace?: string } }>(
      "/can",
      async (request) => {
        const { permission, workspace } = request.query;
        const ctx = moduleContext(request);
        return {
          allowed:
            workspace === undefined
              ? await ctx.can(permission)
              : await ctx.can(permission, { workspace }),
        };
      },
    );
    // Emits an event and queues a job, reads what the outbox got, and rolls
    // back, so the relay never sees these rows. Only this transaction's
    // rows: they share its start time, and rows of earlier tests may not
    // have been relayed yet.
    app.post("/emit", async (request) => {
      const ctx = moduleContext(request);
      let written: { kind: string; body: { workspaceId?: string } }[] = [];
      await ctx.db
        .tx(async (tx) => {
          await ctx.events.emit("note-taking.note.created", { noteId: 1 });
          await ctx.queue("notes.sync").add({ noteId: 1 });
          ({ rows: written } = await tx.execute<{
            kind: string;
            body: { workspaceId?: string };
          }>(
            sql`select kind, body from core.outbox
                 where created_at = now() order by kind`,
          ));
          throw new Error("roll back");
        })
        .catch(() => undefined);
      return written.map(({ kind, body }) => ({
        kind,
        workspaceId: body.workspaceId ?? null,
      }));
    });
  },
});

/** A second module, turned off to show its permissions grant nothing. */
const tasks = defineModule({
  id: "tasks",
  permissions: [
    {
      key: BOARD,
      scope: "workspace",
      defaultRoles: ["manager", "contributor"],
    },
  ],
});

const quietLog: RuntimeLogger = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
  child: () => quietLog,
};

/** Waits until `check` holds, or fails after a few seconds. */
async function eventually(check: () => boolean | Promise<boolean>) {
  const deadline = Date.now() + 5_000;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error("condition not reached");
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

describe("the workspace of a request", () => {
  let database: TestDatabase;
  let cache: Cache;
  let app: FastifyInstance;
  let owner: string;
  let member: string;
  /** A member invited once there were several workspaces: in none. */
  let loner: string;
  let orgA: string;
  let orgB: string;
  /** Workspace 0 of organization A; the member is a contributor there. */
  let main: ModuleWorkspace;
  /** Open; the member is not in it. */
  let studio: ModuleWorkspace;
  /** Archived; the member was a contributor there. */
  let archived: ModuleWorkspace;
  /** Open; the member is its manager. */
  let promo: ModuleWorkspace;
  /** Workspace 0 of organization B, of which the owner is owner too. */
  let foreign: ModuleWorkspace;

  const db = () => database.client.db;

  const request = (
    method: "GET" | "POST",
    url: string,
    cookie: string,
    workspace?: string,
  ) =>
    app.inject({
      method,
      url,
      headers: {
        origin: TEST_ORIGIN,
        cookie,
        ...(workspace === undefined ? {} : { [WORKSPACE_HEADER]: workspace }),
      },
    });

  const can = async (
    cookie: string,
    permission: string,
    { header, workspace }: { header?: string; workspace?: string } = {},
  ) => {
    const query = new URLSearchParams({ permission });
    if (workspace !== undefined) query.set("workspace", workspace);
    const response = await request(
      "GET",
      `/api/m/notes/can?${query.toString()}`,
      cookie,
      header,
    );
    expect(response.statusCode).toBe(200);
    return response.json().allowed as boolean;
  };

  const bootstrap = (cookie: string, workspace?: string) =>
    request("GET", "/api/organizations/current/bootstrap", cookie, workspace);

  const enable = (orgId: string, moduleId: string, enabled = true) =>
    setModuleEnabled(
      { db: db(), cache },
      app.modules,
      orgId,
      moduleId,
      enabled,
    );

  /** Runs `query` acting for the whole organization, as core does. */
  const asCore = <T extends Record<string, unknown>>(
    orgId: string,
    query: ReturnType<typeof sql>,
  ) =>
    withOrgContext(db(), orgId, async (tx) => {
      await tx.execute(sql`select set_config('app.whole_org', 'on', true)`);
      return (await tx.execute<T>(query)).rows;
    });

  const roleId = async (orgId: string, key: string) => {
    const [row] = await asCore<{ id: string }>(
      orgId,
      sql`select id from core.workspace_roles where org_id = ${orgId} and key = ${key}`,
    );
    if (!row) throw new Error(`No role ${key}.`);
    return row.id;
  };

  const mainOf = async (orgId: string): Promise<ModuleWorkspace> => {
    const [row] = await asCore<{ id: string }>(
      orgId,
      sql`select id from core.workspaces where org_id = ${orgId} and number = 0`,
    );
    if (!row) throw new Error("No workspace 0.");
    return { id: row.id, number: 0 };
  };

  const userIdOf = async (cookie: string) => {
    const response = await app.inject({
      method: "GET",
      url: "/api/auth/get-session",
      headers: { cookie },
    });
    return response.json().user.id as string;
  };

  const invite = async (email: string, name: string) => {
    const created = await app.inject({
      method: "POST",
      url: "/api/organizations/current/invitations",
      headers: { origin: TEST_ORIGIN, cookie: owner },
      payload: { email, role: "member" },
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
    return cookiesFrom(joined.headers["set-cookie"]);
  };

  beforeAll(async () => {
    database = await createTestDatabase();
    cache = await createTestCache();
    await syncMultiTenant(db(), true);
    app = buildTestApp(database.client, cache, { multiTenant: true }, {}, [
      notes,
      tasks,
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
    const second = await app.inject({
      method: "POST",
      url: "/api/organizations",
      headers: { origin: TEST_ORIGIN, cookie: owner },
      payload: { name: "Beta", slug: "beta" },
    });
    orgB = second.json().orgId;
    const selected = await app.inject({
      method: "POST",
      url: "/api/session/organization",
      headers: { origin: TEST_ORIGIN, cookie: owner },
      payload: { orgId: orgA },
    });
    expect(selected.statusCode).toBe(204);

    // With one workspace, the member joins it as contributor.
    member = await invite("member@example.com", "Member");
    main = await mainOf(orgA);
    foreign = await mainOf(orgB);
    studio = await createWorkspace(db(), orgA, "Studio");
    archived = await createWorkspace(db(), orgA, "Archive");
    promo = await createWorkspace(db(), orgA, "Promo");
    const memberId = await userIdOf(member);
    const contributor = await roleId(orgA, "contributor");
    const manager = await roleId(orgA, "manager");
    await asCore(
      orgA,
      sql`insert into core.workspace_members (org_id, workspace_id, user_id, role_id)
          values (${orgA}, ${archived.id}, ${memberId}, ${contributor}),
                 (${orgA}, ${promo.id}, ${memberId}, ${manager})`,
    );
    await asCore(
      orgA,
      sql`update core.workspaces set archived_at = now() where id = ${archived.id}`,
    );
    // With several open workspaces, a new member joins none.
    loner = await invite("loner@example.com", "Loner");

    await enable(orgA, "notes");
    await enable(orgA, "tasks");
  });

  afterAll(async () => {
    await app.close();
    cache.disconnect();
    await database.drop();
  });

  describe("the header guard", () => {
    it("refuses another organization's workspace, an archived one and one the member is not in with the same answer", async () => {
      const refusals = await Promise.all(
        [foreign.id, archived.id, studio.id].map(async (workspace) => {
          const response = await request(
            "GET",
            "/api/m/notes/context",
            member,
            workspace,
          );
          return { status: response.statusCode, body: response.body };
        }),
      );
      expect(refusals[0]).toEqual({
        status: 403,
        body: JSON.stringify({
          code: "error.workspace.unavailable",
          params: {},
        }),
      });
      expect(refusals[1]).toEqual(refusals[0]);
      expect(refusals[2]).toEqual(refusals[0]);
    });

    it("answers error.workspace.unavailable for a workspace that does not exist, is archived, or is not the caller's", async () => {
      for (const workspace of [
        "00000000-0000-4000-8000-000000000000",
        archived.id,
        studio.id,
      ]) {
        const response = await request(
          "GET",
          "/api/m/notes/context",
          member,
          workspace,
        );
        expect(response.statusCode).toBe(403);
        expect(response.json()).toEqual({
          code: "error.workspace.unavailable",
          params: {},
        });
      }
    });

    it("leaves the workspace-admin routes their own answer, error.workspace.not_member", async () => {
      const response = await request(
        "GET",
        `/api/organizations/current/workspaces/${studio.number}/members`,
        member,
      );
      expect(response.statusCode).toBe(403);
      expect(response.json()).toEqual({
        code: "error.workspace.not_member",
        params: {},
      });
    });

    it("gives an id that names nothing, or is no id, the same answer", async () => {
      const expected = await request(
        "GET",
        "/api/m/notes/context",
        member,
        studio.id,
      );
      for (const workspace of [
        "00000000-0000-4000-8000-000000000000",
        "0",
        "not-an-id",
      ]) {
        const response = await request(
          "GET",
          "/api/m/notes/context",
          member,
          workspace,
        );
        expect(response.statusCode).toBe(expected.statusCode);
        expect(response.body).toBe(expected.body);
      }
    });

    it("gives a member's own workspace as ctx.workspace, with its id and number", async () => {
      for (const workspace of [main, promo]) {
        const response = await request(
          "GET",
          "/api/m/notes/board",
          member,
          workspace.id,
        );
        expect(response.statusCode).toBe(200);
        expect(response.json()).toEqual({ workspace });
      }
    });

    it("accepts the id in upper case", async () => {
      const response = await request(
        "GET",
        "/api/m/notes/context",
        member,
        main.id.toUpperCase(),
      );
      expect(response.json()).toEqual({ workspace: main });
    });

    it("lets an owner into every workspace of the organization, archived included", async () => {
      for (const workspace of [main, studio, archived, promo]) {
        const response = await request(
          "GET",
          "/api/m/notes/board",
          owner,
          workspace.id,
        );
        expect(response.statusCode).toBe(200);
        expect(response.json()).toEqual({ workspace });
      }
    });

    it("refuses an owner a workspace of another organization they own, while working in this one", async () => {
      const response = await request(
        "GET",
        "/api/m/notes/context",
        owner,
        foreign.id,
      );
      expect(response.statusCode).toBe(403);
      expect(response.json()).toEqual({
        code: "error.workspace.unavailable",
        params: {},
      });
    });

    it("leaves ctx.workspace undefined when the request names none", async () => {
      const response = await request("GET", "/api/m/notes/context", member);
      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({ workspace: null });
    });

    it("refuses a workspace-level route a request that names no workspace", async () => {
      const response = await request("GET", "/api/m/notes/board", owner);
      expect(response.statusCode).toBe(403);
      expect(response.json()).toEqual({
        code: "error.workspace.required",
        params: {},
      });
    });
  });

  describe("a member in no workspace", () => {
    it("uses organization-level routes", async () => {
      const response = await request("GET", "/api/m/notes/context", loner);
      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({ workspace: null });
      expect(await can(loner, "notes.read")).toBe(true);
    });

    it("is refused workspace-level routes", async () => {
      const response = await request("GET", "/api/m/notes/board", loner);
      expect(response.statusCode).toBe(403);
      expect(response.json().code).toBe("error.workspace.required");
    });

    it("cannot name a workspace, not even workspace 0", async () => {
      const response = await request(
        "GET",
        "/api/m/notes/context",
        loner,
        main.id,
      );
      expect(response.statusCode).toBe(403);
      expect(response.json().code).toBe("error.workspace.unavailable");
    });

    it("holds no workspace-scoped permission anywhere", async () => {
      for (const workspace of [main, studio, promo]) {
        expect(await can(loner, EDIT, { workspace: workspace.id })).toBe(false);
      }
    });

    it("gets no workspaces in the bootstrap response", async () => {
      const response = await bootstrap(loner);
      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({
        workspaces: [],
        workspace: null,
      });
    });
  });

  describe("ctx.can", () => {
    it("is false for a workspace-scoped permission with no workspace", async () => {
      expect(await can(member, EDIT)).toBe(false);
      expect(await can(owner, EDIT)).toBe(false);
      expect(await can(owner, MANAGE_MEMBERS)).toBe(false);
    });

    it("reads the role the member holds in that workspace", async () => {
      // A contributor in workspace 0, the manager of Promo.
      expect(await can(member, EDIT, { header: main.id })).toBe(true);
      expect(await can(member, APPROVE, { header: main.id })).toBe(false);
      expect(await can(member, MANAGE_MEMBERS, { header: main.id })).toBe(
        false,
      );
      expect(await can(member, APPROVE, { header: promo.id })).toBe(true);
      expect(await can(member, MANAGE_MEMBERS, { header: promo.id })).toBe(
        true,
      );
    });

    it("checks the workspace given, not the request's", async () => {
      expect(
        await can(member, APPROVE, { header: main.id, workspace: promo.id }),
      ).toBe(true);
      expect(
        await can(member, EDIT, { header: main.id, workspace: studio.id }),
      ).toBe(false);
      expect(
        await can(member, EDIT, { header: main.id, workspace: archived.id }),
      ).toBe(false);
      expect(
        await can(member, EDIT, { header: main.id, workspace: foreign.id }),
      ).toBe(false);
      expect(
        await can(member, EDIT, { header: main.id, workspace: "nothing" }),
      ).toBe(false);
    });

    it("follows the stored grants, not the declared defaults", async () => {
      const contributor = await roleId(orgA, "contributor");
      const ownerId = await userIdOf(owner);
      await setRolePermissions(db(), orgA, ownerId, contributor, {
        revoke: [EDIT],
      });
      try {
        expect(await can(member, EDIT, { header: main.id })).toBe(false);
      } finally {
        await setRolePermissions(db(), orgA, ownerId, contributor, {
          grant: [EDIT],
        });
      }
      expect(await can(member, EDIT, { header: main.id })).toBe(true);
    });

    it("gives an owner every workspace-scoped permission in every workspace, archived included", async () => {
      for (const workspace of [main, studio, archived, promo]) {
        for (const permission of [EDIT, APPROVE, MANAGE_MEMBERS]) {
          expect(
            await can(owner, permission, { workspace: workspace.id }),
          ).toBe(true);
        }
      }
    });

    it("gives an owner nothing in another organization's workspace", async () => {
      expect(await can(owner, EDIT, { workspace: foreign.id })).toBe(false);
    });

    it("grants nothing for a permission of a disabled module", async () => {
      expect(await can(member, BOARD, { header: main.id })).toBe(true);
      await enable(orgA, "tasks", false);
      try {
        expect(await can(member, BOARD, { header: main.id })).toBe(false);
        expect(await can(owner, BOARD, { header: main.id })).toBe(false);
        expect(await can(owner, BOARD, { workspace: archived.id })).toBe(false);
      } finally {
        await enable(orgA, "tasks");
      }
    });

    it("ignores the workspace for an organization-scoped permission", async () => {
      expect(await can(member, "notes.read", { workspace: studio.id })).toBe(
        true,
      );
    });
  });

  describe("the bootstrap response", () => {
    it("lists only the member's open workspaces, never hidden ones", async () => {
      const response = await bootstrap(member);
      expect(response.statusCode).toBe(200);
      const body = response.json();
      expect(body.workspaces).toEqual([
        { ...main, key: "default", name: null, archived: false },
        { ...promo, key: null, name: "Promo", archived: false },
      ]);
      expect(body.workspace).toBeNull();
      expect(body.permissions).not.toContain(EDIT);
      const ids = JSON.stringify(body);
      for (const hidden of [studio, archived, foreign]) {
        expect(ids).not.toContain(hidden.id);
      }
    });

    it("lists every workspace for an owner, archived ones marked", async () => {
      const response = await bootstrap(owner);
      expect(
        response
          .json()
          .workspaces.map((w: { number: number; archived: boolean }) => [
            w.number,
            w.archived,
          ]),
      ).toEqual([
        [0, false],
        [1, false],
        [2, true],
        [3, false],
      ]);
    });

    it("names the current workspace and the permissions held there", async () => {
      const inMain = (await bootstrap(member, main.id)).json();
      expect(inMain.workspace).toEqual(main);
      expect(inMain.permissions).toEqual(
        expect.arrayContaining(["notes.read", EDIT, BOARD]),
      );
      expect(inMain.permissions).not.toContain(APPROVE);
      expect(inMain.permissions).not.toContain(MANAGE_MEMBERS);
      const inPromo = (await bootstrap(member, promo.id)).json();
      expect(inPromo.permissions).toEqual(
        expect.arrayContaining([EDIT, APPROVE, MANAGE_MEMBERS]),
      );
    });

    it("gives an owner every workspace-scoped permission, but none of a disabled module", async () => {
      await enable(orgA, "tasks", false);
      try {
        const body = (await bootstrap(owner, archived.id)).json();
        expect(body.workspace).toEqual(archived);
        expect(body.permissions).toEqual(
          expect.arrayContaining([MANAGE_MEMBERS, EDIT, APPROVE]),
        );
        expect(body.permissions).not.toContain(BOARD);
      } finally {
        await enable(orgA, "tasks");
      }
    });

    it("refuses a workspace the user cannot open with the guard's answer", async () => {
      for (const workspace of [foreign.id, archived.id, studio.id]) {
        const response = await bootstrap(member, workspace);
        expect(response.statusCode).toBe(403);
        expect(response.json()).toEqual({
          code: "error.workspace.unavailable",
          params: {},
        });
      }
    });
  });

  describe("events and jobs", () => {
    let connection: ReturnType<typeof createQueueConnection>;
    let runtime: ModuleRuntime;

    beforeAll(() => {
      connection = createQueueConnection(serviceUrls().cacheUrl);
      runtime = createModuleRuntime({
        services: { db: db(), cache },
        registry: app.modules,
        connection,
        log: quietLog,
        prefix: `test-${randomBytes(6).toString("hex")}`,
        pollMs: 20,
      });
      runtime.start();
    });

    afterAll(async () => {
      await runtime.close();
      connection.disconnect();
    });

    beforeEach(() => {
      seen.length = 0;
    });

    const ctxIn = (workspace?: ModuleWorkspace) =>
      createModuleContext({
        services: { db: db(), cache },
        registry: app.modules,
        moduleId: "notes",
        orgId: orgA,
        log: quietLog,
        ...(workspace ? { workspace } : {}),
      });

    it("records the request's workspace on the events and jobs it creates", async () => {
      const inMain = await request(
        "POST",
        "/api/m/notes/emit",
        member,
        main.id,
      );
      expect(inMain.json()).toEqual([
        { kind: "event", workspaceId: main.id },
        { kind: "job", workspaceId: main.id },
      ]);
      const inNone = await request("POST", "/api/m/notes/emit", member);
      expect(inNone.json()).toEqual([
        { kind: "event", workspaceId: null },
        { kind: "job", workspaceId: null },
      ]);
    });

    it("gives handlers and jobs the workspace they were created in", async () => {
      const ctx = ctxIn(archived);
      await ctx.db.tx(() =>
        ctx.events.emit("note-taking.note.created", { noteId: 2 }),
      );
      await ctx.queue("notes.sync").add({ noteId: 2 });
      await eventually(() => seen.length === 2);
      expect(seen).toEqual(
        expect.arrayContaining([
          { kind: "event", workspace: archived },
          { kind: "job", workspace: archived },
        ]),
      );
    });

    it("gives no workspace to handlers and jobs created in none", async () => {
      const ctx = ctxIn();
      await ctx.queue("notes.sync").add({ noteId: 3 });
      await eventually(() => seen.length === 1);
      expect(seen).toEqual([{ kind: "job", workspace: null }]);
    });

    it("keeps a parked job's workspace until it runs again", async () => {
      await enable(orgA, "notes", false);
      try {
        await ctxIn(promo).queue("notes.sync").add({ noteId: 4 });
        await eventually(
          async () =>
            (await countParkedJobs({ db: db(), cache }, orgA, "notes"))
              .resume === 1,
        );
        expect(seen).toEqual([]);
      } finally {
        await enable(orgA, "notes");
      }
      await eventually(() => seen.length === 1);
      expect(seen).toEqual([{ kind: "job", workspace: promo }]);
    });
  });
});
