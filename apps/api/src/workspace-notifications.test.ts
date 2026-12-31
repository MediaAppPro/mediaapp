// A workspace on notifications and invitations, and which workspaces'
// members the caller may manage in the bootstrap response (#105, step 9).
import {
  type Cache,
  type QueuedJob,
  type RuntimeLogger,
  NOTIFICATION_DELIVERY_JOB,
  createInvitation,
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
const MANAGE_MEMBERS = "workspace.members.manage";

/** One notification type of each scope, and a workspace permission. */
const projects = defineModule({
  id: "projects",
  permissions: [
    {
      key: "projects.task.read",
      scope: "workspace",
      defaultRoles: ["manager", "contributor", "reviewer"],
    },
  ],
  notifications: {
    task_assigned: { default: "on", scope: "workspace", kind: testKind },
    digest: { default: "on", scope: "organization", kind: testKind },
  },
});

const quietLog: RuntimeLogger = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
  child: () => quietLog,
};

interface InboxRow {
  id: string;
  type: string;
  workspace: { number: number; key: string | null; name: string | null };
  workspaceHidden: boolean;
}

describe("workspaces on notifications and invitations", () => {
  let database: TestDatabase;
  let cache: Cache;
  let app: FastifyInstance;
  let orgId: string;
  let otherOrgWorkspace: string;
  const cookies: Record<string, string> = {};
  const ids: Record<string, string> = {};
  const roles: Record<string, string> = {};
  /** Workspace ids by number. */
  const workspaces: Record<number, string> = {};
  const DESK = 1;
  const OLD = 2;
  const SPARE = 3;

  const db = () => database.client.db;

  const call = (
    method: "GET" | "POST" | "PATCH" | "DELETE",
    url: string,
    cookie: string,
    payload?: Record<string, unknown>,
  ) =>
    app.inject({
      method,
      url,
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

  const tokenOf = (link: string) =>
    new URLSearchParams(new URL(link, "http://app").hash.slice(1));

  /** Accepts an invitation link as a new account named `name`. */
  const accept = async (link: string, name: string) => {
    const params = tokenOf(link);
    const joined = await app.inject({
      method: "POST",
      url: "/api/invitations/accept",
      headers: { origin: TEST_ORIGIN },
      payload: {
        org: params.get("org"),
        token: params.get("token"),
        name,
        password: PASSWORD,
      },
    });
    expect(joined.statusCode).toBe(201);
    cookies[name] = cookiesFrom(joined.headers["set-cookie"]);
    ids[name] = await userIdOf(cookies[name]);
  };

  const invite = async (name: string, extra: Record<string, unknown> = {}) => {
    const created = await call(
      "POST",
      `${BASE}/invitations`,
      cookies["Ana"] ?? "",
      { email: `${name.toLowerCase()}@example.com`, role: "member", ...extra },
    );
    expect(created.statusCode).toBe(201);
    await accept(created.json().link, name);
  };

  /** The workspaces `name` belongs to directly, by number, with the role. */
  const membershipsOf = async (name: string) =>
    withOrgContext(db(), orgId, async (tx) => {
      await tx.execute(sql`select set_config('app.whole_org', 'on', true)`);
      const { rows } = await tx.execute<{ number: number; role: string }>(
        sql`select w.number, coalesce(r.key, r.name) as role
              from core.workspace_members m
              join core.workspaces w on w.org_id = m.org_id and w.id = m.workspace_id
              join core.workspace_roles r on r.org_id = m.org_id and r.id = m.role_id
             where m.org_id = ${orgId} and m.user_id = ${ids[name] ?? ""}
             order by w.number`,
      );
      return rows;
    });

  /** Sends a notification as `projects`, as an event handler would. */
  const notify = (type: string, input: Record<string, unknown>) => {
    const ctx = createModuleContext({
      services: { db: db(), cache },
      registry: app.modules,
      moduleId: "projects",
      orgId,
      log: quietLog,
      // A request's workspace is never taken for a notification.
      workspace: { id: workspaces[0] ?? "", number: 0 },
    });
    return ctx.db.tx(() => ctx.notify(type, input as never));
  };

  const deliverPending = async () => {
    const jobs = await withOrgContext(db(), orgId, async (tx) => {
      const { rows } = await tx.execute<{ body: QueuedJob }>(
        sql`delete from core.outbox where name = ${NOTIFICATION_DELIVERY_JOB} returning body`,
      );
      return rows.map((row) => row.body);
    });
    for (const job of jobs) {
      await deliverNotification({ db: db(), cache }, app.modules, job);
    }
  };

  const inbox = async (name: string) => {
    const response = await call(
      "GET",
      "/api/notifications?filter=all",
      cookies[name] ?? "",
    );
    expect(response.statusCode).toBe(200);
    return response.json().notifications as InboxRow[];
  };

  const clearInboxes = async () => {
    for (const name of Object.keys(ids)) {
      await withOrgContext(db(), orgId, async (tx) => {
        await tx.execute(
          sql`select set_config('app.user_id', ${ids[name] ?? ""}, true)`,
        );
        await tx.execute(sql`delete from core.notifications`);
      });
    }
  };

  const bootstrapOf = async (name: string) => {
    const response = await call(
      "GET",
      `${BASE}/bootstrap`,
      cookies[name] ?? "",
    );
    expect(response.statusCode).toBe(200);
    return response.json() as {
      workspaces: { id: string; number: number }[];
      manageMembersIn: number[];
      severalWorkspaces: boolean;
    };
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
    cookies["Ana"] = cookiesFrom(setup.headers["set-cookie"]);
    ids["Ana"] = await userIdOf(cookies["Ana"]);
    await setModuleEnabled(
      { db: db(), cache },
      app.modules,
      orgId,
      "projects",
      true,
    );

    // Another organization, with its own workspace 0.
    const beta = await call("POST", "/api/organizations", cookies["Ana"], {
      name: "Beta",
      slug: "beta",
    });
    expect(beta.statusCode).toBe(201);
    await call("POST", "/api/session/organization", cookies["Ana"], {
      orgId: beta.json().orgId,
    });
    const [betaMain] = (await bootstrapOf("Ana")).workspaces;
    otherOrgWorkspace = betaMain?.id ?? "";
    await call("POST", "/api/session/organization", cookies["Ana"], { orgId });

    // With one workspace, everyone joins it as contributor.
    await invite("Ben");
    await invite("Cyd");

    const listed = await call("GET", `${BASE}/workspace-roles`, cookies["Ana"]);
    for (const role of listed.json().roles as { id: string; key: string }[]) {
      roles[role.key] = role.id;
    }
    // Lead may manage members and holds nothing else.
    const lead = await call("POST", `${BASE}/workspace-roles`, cookies["Ana"], {
      name: "Lead",
    });
    expect(lead.statusCode).toBe(201);
    roles["lead"] = lead.json().id;
    const granted = await call(
      "PATCH",
      `${BASE}/workspace-roles/${roles["lead"]}/permissions`,
      cookies["Ana"],
      { grant: [MANAGE_MEMBERS] },
    );
    expect(granted.statusCode).toBe(200);

    for (const name of ["Desk", "Old", "Spare"]) {
      const created = await call("POST", `${BASE}/workspaces`, cookies["Ana"], {
        name,
      });
      expect(created.statusCode).toBe(201);
    }
    for (const workspace of (await bootstrapOf("Ana")).workspaces) {
      workspaces[workspace.number] = workspace.id;
    }
    const added = await call(
      "POST",
      `${BASE}/workspaces/${DESK}/members`,
      cookies["Ana"],
      { userId: ids["Ben"], roleId: roles["lead"] },
    );
    expect(added.statusCode).toBe(201);
    const archived = await call(
      "PATCH",
      `${BASE}/workspaces/${OLD}`,
      cookies["Ana"],
      { archived: true },
    );
    expect(archived.statusCode).toBe(200);
  });

  afterAll(async () => {
    await app.close();
    cache.disconnect();
    await database.drop();
  });

  beforeEach(async () => {
    await deliverPending();
    await clearInboxes();
  });

  describe("notifications", () => {
    it("refuses a workspace-scoped notification sent without a workspace", async () => {
      await expect(
        notify("task_assigned", { to: [ids["Ben"]] }),
      ).rejects.toThrow('the type has scope "workspace"');
    });

    it("refuses an organization-scoped notification sent with a workspace", async () => {
      await expect(
        notify("digest", { to: [ids["Ben"]], workspace: workspaces[DESK] }),
      ).rejects.toThrow('the type has scope "organization"');
    });

    it("reaches only those who can open the workspace, and names it to them", async () => {
      await notify("task_assigned", {
        to: [ids["Ana"], ids["Ben"], ids["Cyd"]],
        workspace: workspaces[DESK],
      });
      await deliverPending();

      expect(await inbox("Cyd")).toEqual([]);
      for (const name of ["Ana", "Ben"]) {
        const [row, ...rest] = await inbox(name);
        expect(rest).toEqual([]);
        expect(row).toMatchObject({
          type: "projects.task_assigned",
          workspace: { number: DESK, key: null, name: "Desk" },
          workspaceHidden: false,
        });
      }
    });

    it("delivers nothing to members about an archived workspace", async () => {
      await notify("task_assigned", {
        to: [ids["Ben"], ids["Cyd"]],
        workspace: workspaces[OLD],
      });
      await deliverPending();
      expect(await inbox("Ben")).toEqual([]);
      expect(await inbox("Cyd")).toEqual([]);
    });

    it("delivers to nobody for another organization's workspace", async () => {
      await notify("task_assigned", {
        to: [ids["Ana"], ids["Ben"]],
        workspace: otherOrgWorkspace,
      });
      await deliverPending();
      expect(await inbox("Ana")).toEqual([]);
      expect(await inbox("Ben")).toEqual([]);
    });

    it("keeps an organization-scoped notification unlabelled", async () => {
      await notify("digest", { to: [ids["Cyd"]] });
      await deliverPending();
      const [row] = await inbox("Cyd");
      expect(row).toMatchObject({ workspace: null, workspaceHidden: false });
    });

    it("hides the workspace from a recipient who lost access to it", async () => {
      const added = await call(
        "POST",
        `${BASE}/workspaces/${SPARE}/members`,
        cookies["Ana"] ?? "",
        { userId: ids["Cyd"], roleId: roles["reviewer"] },
      );
      expect(added.statusCode).toBe(201);
      await notify("task_assigned", {
        to: [ids["Ana"], ids["Cyd"]],
        workspace: workspaces[SPARE],
      });
      await deliverPending();
      expect((await inbox("Cyd"))[0]).toMatchObject({
        workspace: { number: SPARE, name: "Spare" },
        workspaceHidden: false,
      });

      const removed = await call(
        "DELETE",
        `${BASE}/workspaces/${SPARE}/members/${ids["Cyd"]}`,
        cookies["Ana"] ?? "",
      );
      expect(removed.statusCode).toBe(204);

      const response = await call(
        "GET",
        "/api/notifications?filter=all",
        cookies["Cyd"] ?? "",
      );
      const [row] = response.json().notifications as InboxRow[];
      expect(row).toMatchObject({ workspace: null, workspaceHidden: true });
      expect(response.body).not.toContain("Spare");
      expect(response.body).not.toContain(workspaces[SPARE]);
      expect(response.body).not.toContain(`"number"`);
      // Owners and admins can open every workspace.
      expect((await inbox("Ana"))[0]).toMatchObject({
        workspace: { number: SPARE },
        workspaceHidden: false,
      });
    });
  });

  describe("invitations", () => {
    const refusal = async (body: Record<string, unknown>) => {
      const response = await call(
        "POST",
        `${BASE}/invitations`,
        cookies["Ana"] ?? "",
        { email: "new@example.com", role: "member", ...body },
      );
      return { status: response.statusCode, code: response.json().code };
    };

    it("refuses a workspace of another organization", async () => {
      expect(
        await refusal({
          workspaceId: otherOrgWorkspace,
          workspaceRoleId: roles["reviewer"],
        }),
      ).toEqual({ status: 403, code: "error.workspace.not_member" });
    });

    it("refuses an archived workspace", async () => {
      expect(
        await refusal({
          workspaceId: workspaces[OLD],
          workspaceRoleId: roles["reviewer"],
        }),
      ).toEqual({ status: 409, code: "error.workspace.archived" });
    });

    it("refuses a workspace without a role", async () => {
      expect((await refusal({ workspaceId: workspaces[DESK] })).status).toBe(
        400,
      );
    });

    it("refuses a role the inviter may not give there", async () => {
      // Ben manages Desk's members as Lead, which lacks projects.task.read.
      await expect(
        createInvitation(db(), {
          orgId,
          email: "dee@example.com",
          role: "member",
          invitedBy: ids["Ben"] ?? "",
          workspace: {
            workspaceId: workspaces[DESK] ?? "",
            workspaceRoleId: roles["contributor"] ?? "",
          },
        }),
      ).rejects.toMatchObject({ code: "error.workspace.role_not_allowed" });
      // Nor in a workspace whose members he does not manage.
      await expect(
        createInvitation(db(), {
          orgId,
          email: "dee@example.com",
          role: "member",
          invitedBy: ids["Ben"] ?? "",
          workspace: {
            workspaceId: workspaces[SPARE] ?? "",
            workspaceRoleId: roles["lead"] ?? "",
          },
        }),
      ).rejects.toMatchObject({ code: "error.workspace.not_member" });
      // A role whose permissions he holds is given.
      const { link } = await createInvitation(db(), {
        orgId,
        email: "dee@example.com",
        role: "member",
        invitedBy: ids["Ben"] ?? "",
        workspace: {
          workspaceId: workspaces[DESK] ?? "",
          workspaceRoleId: roles["lead"] ?? "",
        },
      });
      await accept(link, "Dee");
      expect(await membershipsOf("Dee")).toEqual([
        { number: DESK, role: "Lead" },
      ]);
    });

    it("joins the workspace it names, with its role", async () => {
      await invite("Eve", {
        workspaceId: workspaces[SPARE],
        workspaceRoleId: roles["reviewer"],
      });
      expect(await membershipsOf("Eve")).toEqual([
        { number: SPARE, role: "reviewer" },
      ]);
    });

    it("renews and is accepted without a workspace or role archived since", async () => {
      const temp = await call(
        "POST",
        `${BASE}/workspace-roles`,
        cookies["Ana"] ?? "",
        { name: "Temp" },
      );
      expect(temp.statusCode).toBe(201);
      const created = await call(
        "POST",
        `${BASE}/invitations`,
        cookies["Ana"] ?? "",
        {
          email: "gil@example.com",
          role: "member",
          workspaceId: workspaces[SPARE],
          workspaceRoleId: temp.json().id,
        },
      );
      expect(created.statusCode).toBe(201);
      const archived = await call(
        "PATCH",
        `${BASE}/workspace-roles/${temp.json().id}`,
        cookies["Ana"] ?? "",
        { archived: true },
      );
      expect(archived.statusCode).toBe(200);

      const renewed = await call(
        "POST",
        `${BASE}/invitations/${created.json().id}/renew`,
        cookies["Ana"] ?? "",
        { by: "link" },
      );
      expect(renewed.statusCode).toBe(201);
      await accept(renewed.json().link, "Gil");
      expect(await membershipsOf("Gil")).toEqual([]);
    });

    it("joins none when it names no workspace and there are several", async () => {
      await invite("Fay");
      expect(await membershipsOf("Fay")).toEqual([]);
      expect((await bootstrapOf("Fay")).workspaces).toEqual([]);
    });
  });

  describe("the bootstrap response", () => {
    it("lists every workspace for an owner", async () => {
      expect((await bootstrapOf("Ana")).manageMembersIn).toEqual([
        0,
        DESK,
        OLD,
        SPARE,
      ]);
    });

    it("lists the workspaces where a manager may manage members", async () => {
      expect((await bootstrapOf("Ben")).manageMembersIn).toEqual([DESK]);
    });

    it("lists none for a plain member", async () => {
      const cyd = await bootstrapOf("Cyd");
      expect(cyd.workspaces.map(({ number }) => number)).toEqual([0]);
      expect(cyd.manageMembersIn).toEqual([]);
    });

    it("tells a member of workspace 0 alone that there are several", async () => {
      expect((await bootstrapOf("Cyd")).severalWorkspaces).toBe(true);
    });
  });
});
