// What people are told about a running workflow (#173): each type reaches the
// people it is for and nobody else, whether or not they can open the item's
// home workspace, whoever made the move is left out, only that workspace's
// managers are asked to choose someone, and a move that rolls back sends
// nothing.
import {
  type Cache,
  type QueuedJob,
  type RuntimeLogger,
  NOTIFICATION_DELIVERY_JOB,
  createModuleContext,
  defineModule,
  defineWorkflowStep,
  deliverNotification,
  openSetup,
  setModuleEnabled,
  syncMultiTenant,
  withOrgContext,
  workflowRunsOf,
} from "@mediaapp/core/host";
import {
  ITEM_TITLE_MAX,
  type ItemWorkflow,
  WORKFLOW_NOTE_MAX,
} from "@mediaapp/shared";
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

const studio = defineModule({
  id: "studio",
  workflowSteps: [
    defineWorkflowStep({
      id: "edit",
      name: "studio.steps.edit",
      performedBy: "person",
      outcomes: ["done"],
      page: "/studio/edits",
    }),
  ],
});

const quietLog: RuntimeLogger = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
  child: () => quietLog,
};

type Step = Record<string, unknown>;

interface At {
  itemId: string;
  stepId: string;
}

describe("notifications about a workflow", () => {
  let database: TestDatabase;
  let cache: Cache;
  let app: FastifyInstance;
  let orgA: string;
  let orgB: string;
  /** The home workspace of every item here, which Far cannot open. */
  let room: string;
  let memberRole: string;
  /** Ann, Ben and Far. */
  let team: string;
  const cookies: Record<string, string> = {};
  const ids: Record<string, string> = {};

  const db = () => database.client.db;
  const idOf = (name: string) => ids[name] as string;

  const edit = (performer: Step): Step => ({ type: "studio/edit", performer });
  const byAnyone = edit({ kind: "anyone" });
  const byTeam = (teamId = team) => edit({ kind: "team", teamId });
  const byManager = (teamId = team) => edit({ kind: "assigned", teamId });
  const byPerson = (name: string) =>
    edit({ kind: "person", userId: idOf(name), exceptions: [] });
  const approval = (returnTo: number): Step => ({
    type: "core/approve",
    performer: { kind: "anyone" },
    returnTo,
  });

  const call = (
    who: string,
    method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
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
        ...(workspace ? { "x-mediaapp-workspace": workspace } : {}),
      },
      ...(payload === undefined ? {} : { payload }),
    });

  /** A request that must succeed, and its answer. */
  const done = async (...request: Parameters<typeof call>) => {
    const response = await call(...request);
    expect(response.body).not.toContain('"code"');
    expect(response.statusCode).toBeLessThan(300);
    return response.body === "" ? undefined : response.json();
  };

  const invite = async (name: string, role: "owner" | "admin" | "member") => {
    const { link } = await done("Owner", "POST", `${BASE}/invitations`, {
      email: `${name.toLowerCase()}@example.com`,
      role,
    });
    const parts = new URLSearchParams(
      new URL(link, "http://app").hash.slice(1),
    );
    const joined = await app.inject({
      method: "POST",
      url: "/api/invitations/accept",
      headers: { origin: TEST_ORIGIN },
      payload: {
        org: parts.get("org"),
        token: parts.get("token"),
        name,
        password: PASSWORD,
      },
    });
    expect(joined.statusCode).toBe(201);
    cookies[name] = cookiesFrom(joined.headers["set-cookie"]);
    const session = await call(name, "GET", "/api/auth/get-session");
    ids[name] = session.json().user.id as string;
  };

  const joinRoom = (name: string, roleId = memberRole) =>
    done("Owner", "POST", `${BASE}/workspaces/1/members`, {
      userId: idOf(name),
      roleId,
    });

  const newTeam = async (name: string, ...members: string[]) => {
    const { id } = (await done("Owner", "POST", "/api/teams", { name })).team;
    await done("Owner", "POST", `/api/teams/${id}/members`, {
      userIds: members.map(idOf),
    });
    return id as string;
  };

  let types = 0;
  /** A new item type whose workflow is "create" and `steps`. */
  const typeWith = async (...steps: Step[]): Promise<string> => {
    types += 1;
    const { id: typeId } = await done("Owner", "POST", "/api/items/types", {
      name: `Type ${types}`,
    });
    const { id } = await done("Owner", "POST", "/api/workflows", {
      typeId,
      steps: [{ type: "core/create", performer: { kind: "anyone" } }, ...steps],
    });
    await done("Owner", "PUT", `/api/workflows/${id}/active`, { active: true });
    await done(
      "Owner",
      "PUT",
      `${BASE}/workspaces/1/workflow-settings/${typeId}`,
      { mode: "required" },
    );
    return typeId;
  };

  const stepOf = async (itemId: string): Promise<At> => {
    const { workflow } = (await done(
      "Owner",
      "GET",
      `/api/items/${itemId}/workflow`,
    )) as { workflow: ItemWorkflow };
    return { itemId, stepId: workflow.step?.id as string };
  };

  /** A new item, which Writer creates in the room. */
  const itemOf = async (typeId: string, title = "The item") => {
    const { id } = await done(
      "Writer",
      "POST",
      "/api/items",
      { title, typeId },
      room,
    );
    return stepOf(id as string);
  };
  const itemWith = async (...steps: Step[]) => itemOf(await typeWith(...steps));

  const url = ({ itemId, stepId }: At, move: string) =>
    `/api/items/${itemId}/workflow/steps/${stepId}/${move}`;
  const claim = (who: string, at: At) => done(who, "POST", url(at, "claim"));
  const release = (who: string, at: At) =>
    done(who, "POST", url(at, "release"));
  const assign = (who: string, at: At, to: string) =>
    done(who, "PUT", url(at, "assignee"), { userId: idOf(to) });
  const finish = async (
    who: string,
    at: At,
    outcome = "done",
    note?: string,
  ) => {
    await done(who, "POST", url(at, "finish"), {
      outcome,
      ...(note === undefined ? {} : { note }),
    });
    return stepOf(at.itemId);
  };
  const except = (
    who: string,
    at: At,
    kind: string,
    fields: Record<string, unknown> = {},
  ) =>
    done(who, "POST", url(at, "exception"), {
      kind,
      reason: "Because",
      ...fields,
    });

  const waitingJobs = (orgId: string) =>
    withOrgContext(db(), orgId, async (tx) => {
      const { rows } = await tx.execute<{ body: QueuedJob }>(
        sql`delete from core.outbox where name = ${NOTIFICATION_DELIVERY_JOB}
            returning seq, body`,
      );
      return rows.map((row) => row.body);
    });

  /** Forgets what was sent so far. */
  const forget = async () => {
    await waitingJobs(orgA);
    await waitingJobs(orgB);
  };

  type Row = {
    type: string;
    actor_id: string | null;
    params: Record<string, unknown>;
    target: unknown;
    group_key: string | null;
    workspace_id: string | null;
  };

  /** Delivers what waits: the rows it made, by who received them. */
  const deliver = async (): Promise<Record<string, Row[]>> => {
    const got: Record<string, Row[]> = {};
    for (const orgId of [orgA, orgB]) {
      const jobs = await waitingJobs(orgId);
      for (const job of jobs) {
        await deliverNotification({ db: db(), cache }, app.modules, job);
      }
      const sources = jobs.map(
        ({ data }) => (data as { sourceId: string }).sourceId,
      );
      for (const [name, userId] of Object.entries(ids)) {
        const { rows } = await withOrgContext(db(), orgId, async (tx) => {
          await tx.execute(
            sql`select set_config('app.user_id', ${userId}, true)`,
          );
          return tx.execute<Row>(
            sql`select type, actor_id, params, target, group_key, workspace_id
                  from core.notifications
                 where source_id = any(${sql.param(sources)}::uuid[])
                 order by type`,
          );
        });
        if (rows.length > 0) got[name] = [...(got[name] ?? []), ...rows];
      }
    }
    return got;
  };

  /** Who was told what since last asked: the types, without "core.workflow_". */
  const told = async () =>
    Object.fromEntries(
      Object.entries(await deliver()).map(([name, rows]) => [
        name,
        rows.map(({ type }) => type.replace("core.workflow_", "")),
      ]),
    );

  const contextFor = (name: string) =>
    createModuleContext({
      services: { db: db(), cache },
      registry: app.modules,
      moduleId: "core",
      orgId: orgA,
      user: { id: idOf(name), role: "member" },
      log: quietLog,
    });

  beforeAll(async () => {
    database = await createTestDatabase();
    cache = await createTestCache();
    await syncMultiTenant(db(), true);
    app = buildTestApp(database.client, cache, { multiTenant: true }, {}, [
      studio,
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
    ids["Owner"] = setup.json().userId;
    orgA = setup.json().orgId;
    await setModuleEnabled(
      { db: db(), cache },
      app.modules,
      orgA,
      "studio",
      true,
    );
    room = (await done("Owner", "POST", `${BASE}/workspaces`, { name: "Room" }))
      .id;
    const { roles } = (await done(
      "Owner",
      "GET",
      `${BASE}/workspace-roles`,
    )) as { roles: { id: string; key: string }[] };
    const roleOf = (key: string) =>
      roles.find((role) => role.key === key)?.id as string;
    memberRole = roleOf("contributor");
    await invite("Admin", "admin");
    for (const name of [
      "Ann",
      "Ben",
      "Cat",
      "Writer",
      "Far",
      "Chief",
      "Rival",
    ]) {
      await invite(name, "member");
    }
    for (const name of ["Ann", "Ben", "Cat", "Writer"]) await joinRoom(name);
    // Chief manages the room, and nothing else; Rival, another workspace.
    await joinRoom("Chief", roleOf("manager"));
    await done("Owner", "POST", `${BASE}/workspaces`, { name: "Hall" });
    await done("Owner", "POST", `${BASE}/workspaces/2/members`, {
      userId: idOf("Rival"),
      roleId: roleOf("manager"),
    });
    team = await newTeam("Makers", "Ann", "Ben", "Far");

    orgB = (
      await done("Owner", "POST", "/api/organizations", {
        name: "Beta",
        slug: "beta",
      })
    ).orgId;
    await done("Owner", "POST", "/api/session/organization", { orgId: orgB });
    await invite("Outsider", "owner");
    await done("Owner", "POST", "/api/session/organization", { orgId: orgA });
  }, 60_000);

  beforeEach(forget);

  afterAll(async () => {
    await app?.close();
    cache?.disconnect();
    await database?.drop();
  });

  describe("a step is yours", () => {
    it("by its rule, with what the message and the link need", async () => {
      const { itemId } = await itemWith(byPerson("Ann"));
      expect(await deliver()).toEqual({
        Ann: [
          {
            type: "core.workflow_step_given",
            actor_id: idOf("Writer"),
            params: { item: "The item", step: 2 },
            target: { route: "item", params: { itemId } },
            group_key: `core.item:${itemId}`,
            workspace_id: null,
          },
        ],
      });
    });

    it("by a manager's choice, and again for another person", async () => {
      const at = await itemWith(byManager());
      await forget();
      await assign("Chief", at, "Ann");
      expect(await told()).toEqual({ Ann: ["step_given"] });
      await assign("Chief", at, "Ann");
      expect(await told()).toEqual({});
      await assign("Chief", at, "Ben");
      expect(await told()).toEqual({ Ben: ["step_given"] });
    });

    it("by an exception, which tells who had it why", async () => {
      const at = await itemWith(byTeam());
      await claim("Ann", at);
      await forget();
      await except("Chief", at, "give", { userId: idOf("Cat") });
      const rows = await deliver();
      expect(Object.keys(rows).sort()).toEqual(["Ann", "Cat"]);
      expect(rows["Cat"]).toMatchObject([{ type: "core.workflow_step_given" }]);
      expect(rows["Ann"]).toMatchObject([
        {
          type: "core.workflow_step_taken",
          actor_id: idOf("Chief"),
          params: { item: "The item", step: 2, note: "Because" },
        },
      ]);
    });

    it("when someone else gives back the step that is always yours", async () => {
      const at = await itemWith(byPerson("Ann"));
      await except("Chief", at, "give", { userId: idOf("Cat") });
      await forget();
      await release("Cat", at);
      expect(await told()).toEqual({ Ann: ["step_given"] });
    });

    it("is told for each item of a batch", async () => {
      const typeId = await typeWith(byPerson("Ann"));
      await done(
        "Writer",
        "POST",
        "/api/items/batch",
        { items: [1, 2, 3].map((n) => ({ title: `Part ${n}`, typeId })) },
        room,
      );
      expect(await told()).toEqual({
        Ann: ["step_given", "step_given", "step_given"],
      });
    });
  });

  describe("an item came back to you", () => {
    it("with the note, from an approval that returns it or needs changes", async () => {
      for (const outcome of ["return", "approve_with_changes"]) {
        const at = await itemWith(byAnyone, approval(2));
        await claim("Ann", at);
        const next = await finish("Ann", at);
        await claim("Cat", next);
        await forget();
        await finish("Cat", next, outcome, "The sound is <b>low</b>");
        const rows = await deliver();
        expect(Object.keys(rows)).toEqual(["Ann"]);
        expect(rows["Ann"]).toMatchObject([
          {
            type: "core.workflow_item_returned",
            actor_id: idOf("Cat"),
            params: { step: 2, note: "The sound is <b>low</b>" },
          },
        ]);
      }
    });

    it("from a manager who moves it back, and who had the later step", async () => {
      const at = await itemWith(byAnyone, byPerson("Ben"));
      await claim("Ann", at);
      const next = await finish("Ann", at);
      await forget();
      await except("Chief", next, "back", { to: 2 });
      expect(await told()).toEqual({
        Ann: ["item_returned"],
        Ben: ["step_taken"],
      });
    });

    it("tells the team, once who did the step is not in it", async () => {
      const crew = await newTeam("Crew", "Ann", "Ben");
      const at = await itemWith(byTeam(crew), approval(2));
      await claim("Ann", at);
      const next = await finish("Ann", at);
      await claim("Cat", next);
      await done("Owner", "DELETE", `/api/teams/${crew}/members/${ids["Ann"]}`);
      await forget();
      await finish("Cat", next, "return", "Again");
      expect(await told()).toEqual({ Ben: ["team_waiting"] });
    });

    it("keeps as much of a long note as fits, in any script", async () => {
      for (const letter of ["ن", "字", "\u{1F600}", '"']) {
        const fill = (length: number) => letter.repeat(length / letter.length);
        const typeId = await typeWith(byAnyone, approval(2));
        const at = await itemOf(typeId, fill(ITEM_TITLE_MAX));
        await claim("Ann", at);
        const next = await finish("Ann", at);
        await claim("Cat", next);
        await forget();
        await finish("Cat", next, "return", fill(WORKFLOW_NOTE_MAX));
        const [row] = (await deliver())["Ann"] ?? [];
        expect(row?.params["item"]).toBe(fill(ITEM_TITLE_MAX));
        // Whole characters, and at least a quarter of the longest note.
        const note = row?.params["note"] as string;
        expect(note.endsWith("…")).toBe(true);
        expect(note.slice(0, -1).replaceAll(letter, "")).toBe("");
        expect(note.length).toBeGreaterThan(WORKFLOW_NOTE_MAX / 4);
      }
    });

    it("keeps a note that fits as it is", async () => {
      const note = "ن".repeat(900);
      const at = await itemWith(byAnyone, approval(2));
      await claim("Ann", at);
      const next = await finish("Ann", at);
      await claim("Cat", next);
      await forget();
      await finish("Cat", next, "return", note);
      expect((await deliver())["Ann"]?.[0]?.params["note"]).toBe(note);
    });
  });

  describe("a step waits for your team", () => {
    it("tells its members, also one who cannot open the workspace", async () => {
      // Far is in the team, and cannot open the room.
      const at = await itemWith(byTeam());
      const rows = await deliver();
      expect(Object.keys(rows).sort()).toEqual(["Ann", "Ben", "Far"]);
      expect(rows["Far"]).toMatchObject([
        {
          type: "core.workflow_team_waiting",
          group_key: `core.item:${at.itemId}`,
          workspace_id: null,
        },
      ]);
      // In their inbox, it is about no workspace.
      const { notifications } = await done("Far", "GET", "/api/notifications");
      expect(notifications[0]).toMatchObject({
        type: "core.workflow_team_waiting",
        workspace: null,
        workspaceHidden: false,
      });
    });

    it("again when one of them gives it back, who is left out", async () => {
      const at = await itemWith(byTeam());
      await claim("Ann", at);
      await forget();
      await release("Ann", at);
      expect(await told()).toEqual({
        Ben: ["team_waiting"],
        Far: ["team_waiting"],
      });
    });

    it("says nothing of a step that anyone can take", async () => {
      const at = await itemWith(byAnyone);
      await claim("Ann", at);
      await release("Ann", at);
      expect(await told()).toEqual({});
    });
  });

  describe("a manager has to act", () => {
    const managers = {
      Admin: ["needs_manager"],
      Chief: ["needs_manager"],
      Owner: ["needs_manager"],
    };

    it("when a step needs them to choose someone", async () => {
      // Not Rival, who manages another workspace.
      const at = await itemWith(byManager());
      const rows = await deliver();
      expect(Object.keys(rows).sort()).toEqual(Object.keys(managers));
      expect(rows["Chief"]).toMatchObject([
        { type: "core.workflow_needs_manager", workspace_id: room },
      ]);
      await assign("Chief", at, "Ann");
      await forget();
      await release("Ann", at);
      expect(await told()).toEqual(managers);
    });

    it("also one who manages the workspace through a team", async () => {
      await invite("Deputy", "member");
      const deputies = await newTeam("Deputies", "Deputy");
      const { roles } = await done("Owner", "GET", `${BASE}/workspace-roles`);
      await done("Owner", "POST", `${BASE}/workspaces/1/teams`, {
        teamId: deputies,
        roleId: (roles as { id: string; key: string }[]).find(
          ({ key }) => key === "manager",
        )?.id,
      });
      await itemWith(byManager());
      expect(await told()).toEqual({
        ...managers,
        Deputy: ["needs_manager"],
      });
      await done("Owner", "PATCH", `/api/teams/${deputies}`, {
        archived: true,
      });
      await itemWith(byManager());
      expect(await told()).toEqual(managers);
    });

    it("when who holds a step, or whose step it is, leaves the organization", async () => {
      await invite("Leaver", "member");
      await joinRoom("Leaver");
      const held = await itemWith(byAnyone);
      await claim("Leaver", held);
      const theirs = await itemWith(byPerson("Leaver"));
      await release("Leaver", theirs);
      const other = await itemWith(byAnyone);
      await claim("Ann", other);
      const comes = await itemWith(byAnyone, byPerson("Leaver"));
      await claim("Ann", comes);
      const trashed = await itemWith(byPerson("Leaver"));
      await done("Owner", "POST", `/api/items/${trashed.itemId}/trash`);
      await forget();
      await done("Admin", "DELETE", `${BASE}/members/${ids["Leaver"]}`);
      const rows = await deliver();
      expect(Object.keys(rows).sort()).toEqual(["Chief", "Owner"]);
      for (const name of ["Chief", "Owner"]) {
        expect(rows[name]?.map(({ group_key }) => group_key).sort()).toEqual(
          [held, theirs].map(({ itemId }) => `core.item:${itemId}`).sort(),
        );
      }
      // Their step in a workflow that comes to it later.
      await finish("Ann", comes);
      expect(await told()).toEqual(managers);
    });

    it("for an item back from the trash, whose person left meanwhile", async () => {
      await invite("Absent", "member");
      await joinRoom("Absent");
      const theirs = await itemWith(byPerson("Absent"));
      const others = await itemWith(byPerson("Ann"));
      const chosen = await itemWith(byManager());
      const all = [theirs, others, chosen];
      for (const { itemId } of all) {
        await done("Owner", "POST", `/api/items/${itemId}/trash`);
      }
      await done("Owner", "DELETE", `${BASE}/members/${ids["Absent"]}`);
      await forget();
      for (const { itemId } of all) {
        await done("Admin", "POST", `/api/items/${itemId}/restore`);
      }
      const rows = await deliver();
      expect(Object.keys(rows).sort()).toEqual(["Chief", "Owner"]);
      expect(rows["Chief"]).toMatchObject([
        { group_key: `core.item:${theirs.itemId}` },
      ]);
    });

    it("when the last member leaves a team that a step waits for", async () => {
      const pair = await newTeam("Pair", "Ann", "Ben");
      await itemWith(byTeam(pair));
      await forget();
      await done("Owner", "DELETE", `/api/teams/${pair}/members/${ids["Ann"]}`);
      expect(await told()).toEqual({});
      await done("Owner", "DELETE", `/api/teams/${pair}/members/${ids["Ben"]}`);
      expect(await told()).toEqual({
        Admin: ["needs_manager"],
        Chief: ["needs_manager"],
      });
    });

    it("when who holds a step leaves its team, or the team is archived", async () => {
      const crew = await newTeam("Second crew", "Ann", "Ben");
      const byAnn = await itemWith(byTeam(crew));
      await claim("Ann", byAnn);
      const byBen = await itemWith(byManager(crew));
      await assign("Chief", byBen, "Ben");
      // Given by an exception, so no longer about the team.
      const byCat = await itemWith(byTeam(crew));
      await except("Chief", byCat, "give", { userId: idOf("Cat") });
      const waiting = await itemWith(byTeam(crew));
      await forget();

      await done("Owner", "DELETE", `/api/teams/${crew}/members/${ids["Ann"]}`);
      const left = await deliver();
      expect(Object.keys(left).sort()).toEqual(["Admin", "Chief"]);
      expect(left["Chief"]).toMatchObject([
        { group_key: `core.item:${byAnn.itemId}` },
      ]);

      // What Ann had was told already.
      await done("Owner", "PATCH", `/api/teams/${crew}`, { archived: true });
      const archived = await deliver();
      expect(Object.keys(archived).sort()).toEqual(["Admin", "Chief"]);
      expect(
        archived["Chief"]?.map(({ group_key }) => group_key).sort(),
      ).toEqual(
        [byBen, waiting].map(({ itemId }) => `core.item:${itemId}`).sort(),
      );

      // A step that comes to such a team has nobody either.
      await release("Cat", byCat);
      expect(await told()).toEqual(managers);
    });
  });

  describe("a step was taken from you", () => {
    it("by any exception that moves the item on, back or nowhere", async () => {
      for (const kind of ["skip", "cancel"]) {
        const at = await itemWith(byAnyone, byAnyone);
        await claim("Ann", at);
        await forget();
        await except("Chief", at, kind);
        expect((await told())["Ann"]).toEqual(["step_taken"]);
      }
    });

    it("but not by a manager who takes their own", async () => {
      const at = await itemWith(byAnyone, byAnyone);
      await claim("Chief", at);
      await except("Chief", at, "skip");
      expect(await told()).toEqual({});
    });
  });

  describe("the workflow ended", () => {
    const endOf = async () => {
      const rows = await deliver();
      expect(Object.keys(rows)).toEqual(["Writer"]);
      expect(rows["Writer"]).toHaveLength(1);
      expect(rows["Writer"]?.[0]?.type).toBe("core.workflow_ended");
      return rows["Writer"]?.[0]?.params;
    };

    it("tells who created the item that it is done", async () => {
      const at = await itemWith(byAnyone);
      await claim("Ann", at);
      await finish("Ann", at);
      expect(await endOf()).toEqual({ item: "The item", state: "done" });
    });

    it("or rejected, or cancelled, with the reason", async () => {
      const rejected = await itemWith(approval(1));
      await claim("Cat", rejected);
      await finish("Cat", rejected, "reject", "Off topic");
      expect(await endOf()).toEqual({
        item: "The item",
        state: "rejected",
        note: "Off topic",
      });
      const cancelled = await itemWith(byAnyone);
      await except("Chief", cancelled, "cancel");
      expect(await endOf()).toEqual({
        item: "The item",
        state: "cancelled",
        note: "Because",
      });
    });

    it("also when they are in no workspace any more", async () => {
      await invite("Nomad", "member");
      await joinRoom("Nomad");
      const typeId = await typeWith(byAnyone);
      const { id } = await done(
        "Nomad",
        "POST",
        "/api/items",
        { title: "Left behind", typeId },
        room,
      );
      await done(
        "Owner",
        "DELETE",
        `${BASE}/workspaces/1/members/${ids["Nomad"]}`,
      );
      expect(
        (await done("Nomad", "GET", `${BASE}/bootstrap`)).workspaces,
      ).toEqual([]);
      const at = await stepOf(id as string);
      await claim("Ann", at);
      await forget();
      await finish("Ann", at);
      const rows = await deliver();
      expect(Object.keys(rows)).toEqual(["Nomad"]);
      expect(rows["Nomad"]).toMatchObject([
        {
          type: "core.workflow_ended",
          params: { item: "Left behind", state: "done" },
          workspace_id: null,
        },
      ]);
    });

    it("but not of what they ended themselves", async () => {
      const at = await itemWith(byAnyone);
      await claim("Writer", at);
      await finish("Writer", at);
      await itemWith();
      expect(await told()).toEqual({});
    });
  });

  it("tells nobody about what they did themselves", async () => {
    // Writer's own next step, a manager who gives themselves a step, and
    // who returns an item to their own step.
    await itemWith(byPerson("Writer"));
    const at = await itemWith(byTeam());
    await forget();
    await except("Chief", at, "give", { userId: idOf("Chief") });
    expect(await told()).toEqual({});
    const own = await itemWith(byAnyone, approval(2));
    await claim("Cat", own);
    const next = await finish("Cat", own);
    await claim("Cat", next);
    await finish("Cat", next, "return", "I missed something");
    expect(await told()).toEqual({});
  });

  it("tells who has a step, also one who cannot open the workspace", async () => {
    // Far, by a manager's choice, back from an approval and by an exception.
    const at = await itemWith(byManager(), approval(2));
    await forget();
    await assign("Chief", at, "Far");
    expect(await told()).toEqual({ Far: ["step_given"] });
    const next = await finish("Far", at);
    await claim("Cat", next);
    await forget();
    const back = await finish("Cat", next, "return", "Again");
    expect(await told()).toEqual({ Far: ["item_returned"] });
    await except("Chief", back, "give", { userId: idOf("Ann") });
    expect(await told()).toEqual({ Ann: ["step_given"], Far: ["step_taken"] });
  });

  it("sends nothing when the move rolls back", async () => {
    const at = await itemWith(byAnyone, byTeam());
    await claim("Ann", at);
    await forget();
    const ctx = contextFor("Ann");
    let written = 0;
    const runs = workflowRunsOf(
      {
        ...ctx,
        db: {
          ...ctx.db,
          tx: (work: Parameters<typeof ctx.db.tx>[0]) =>
            ctx.db.tx(async (tx) => {
              await work(tx);
              const { rows } = await tx.execute<{ count: number }>(
                sql`select count(*)::int as count from core.outbox
                     where name = ${NOTIFICATION_DELIVERY_JOB}`,
              );
              written = rows[0]?.count ?? 0;
              throw new Error("rolled back");
            }),
        },
      } as typeof ctx,
      async () => [
        { type: "studio/edit", step: { outcomes: ["done"] } } as never,
      ],
    );
    await expect(runs.finish(at.itemId, at.stepId, "done")).rejects.toThrow(
      "rolled back",
    );
    expect(written).toBe(1);
    expect(await told()).toEqual({});
    await finish("Ann", at);
    expect(await told()).toEqual({
      Ben: ["team_waiting"],
      Far: ["team_waiting"],
    });
  });

  it("leaves out who turned the type off, or stopped the item's", async () => {
    const setting = (enabled: boolean) =>
      done(
        "Ann",
        "PUT",
        "/api/notifications/types/core.workflow_team_waiting/channels/inbox",
        { enabled },
      );
    await setting(false);
    try {
      const at = await itemWith(byTeam());
      expect(await told()).toEqual({
        Ben: ["team_waiting"],
        Far: ["team_waiting"],
      });
      // Only that type.
      await except("Chief", at, "give", { userId: idOf("Ann") });
      expect(await told()).toEqual({ Ann: ["step_given"] });
    } finally {
      await setting(true);
    }
    const at = await itemWith(byTeam());
    await done("Ben", "POST", "/api/notifications/mutes", {
      groupKey: `core.item:${at.itemId}`,
    });
    expect(await told()).toEqual({
      Ann: ["team_waiting"],
      Far: ["team_waiting"],
    });
  });

  it("is all on until someone turns it off", async () => {
    const { types: listed } = await done(
      "Cat",
      "GET",
      "/api/notifications/types",
    );
    expect(
      (
        listed as {
          type: string;
          settings: { inbox: { enabled: boolean } };
        }[]
      )
        .filter(({ type }) => type.startsWith("core.workflow_"))
        .map(({ type, settings }) => [type.slice(14), settings.inbox.enabled]),
    ).toEqual([
      ["step_given", true],
      ["item_returned", true],
      ["team_waiting", true],
      ["needs_manager", true],
      ["step_failed", true],
      ["step_taken", true],
      ["ended", true],
    ]);
  });

  it("stays in the organization of the item", async () => {
    // Owner is in both; Outsider owns the other one.
    await itemWith(byManager());
    const jobs = await withOrgContext(db(), orgB, (tx) =>
      tx.execute(sql`select 1 from core.outbox`),
    );
    expect(jobs.rows.length).toBe(0);
    const rows = await deliver();
    expect(rows["Outsider"]).toBeUndefined();
    await done("Owner", "POST", "/api/session/organization", { orgId: orgB });
    try {
      const { notifications } = await done(
        "Owner",
        "GET",
        "/api/notifications",
      );
      expect(notifications).toEqual([]);
    } finally {
      await done("Owner", "POST", "/api/session/organization", { orgId: orgA });
    }
  });
});
