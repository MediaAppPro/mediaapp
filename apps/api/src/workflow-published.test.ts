// What modules read of running workflows (#173; module contract, section 14):
// the view of the steps that items are at, for each kind of reader, and the
// events of the moves, once for each and none when the move rolls back.
import { randomBytes } from "node:crypto";
import {
  type Cache,
  type EventEnvelope,
  type ModuleContext,
  type ModuleRuntime,
  type RuntimeLogger,
  createModuleContext,
  createModuleRuntime,
  createQueueConnection,
  defineModule,
  defineWorkflowStep,
  openSetup,
  setModuleEnabled,
  syncMultiTenant,
  withOrgContext,
} from "@mediaapp/core/host";
import {
  type ItemWorkflow,
  type Items,
  WORKFLOW_EVENTS,
  WORKFLOW_STEPS_VIEW,
  workflowRunEndedEventPayload,
  workflowStepEventPayload,
  workflowStepFinishedEventPayload,
} from "@mediaapp/shared";
import { type SQL, sql } from "drizzle-orm";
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
const BASE = "/api/organizations/current";

/** Declares the step types. Only tests install these modules. */
const studio = defineModule({
  id: "studio",
  workflowSteps: [
    defineWorkflowStep({
      id: "edit",
      name: "studio.steps.edit",
      performedBy: "person",
      outcomes: ["done", "cut_short"],
    }),
    defineWorkflowStep({
      id: "copy",
      name: "studio.steps.copy",
      performedBy: "system",
      outcomes: ["copied"],
      run: () => undefined,
    }),
  ],
});

interface Heard {
  event: EventEnvelope;
  orgId: string;
  workspaceId: string | undefined;
  /** The item's rows in the view, as the handler finds them. */
  rows: Record<string, unknown>[];
}
const heard: Heard[] = [];

/** Reads the view in a query of the module's own, as a module does. */
async function stepsIn(ctx: ModuleContext, itemId: string) {
  const view = await ctx.reads(WORKFLOW_STEPS_VIEW);
  if (view === null) return [];
  const { rows } = await ctx.db.tx((tx) =>
    tx.execute<Record<string, unknown>>(
      sql`select step_type, state from ${sql.raw(view)} where item_id = ${itemId}`,
    ),
  );
  return rows;
}

const listen = async (ctx: ModuleContext, event: EventEnvelope) => {
  const { itemId } = event.payload as { itemId: string };
  heard.push({
    event,
    orgId: ctx.org.id,
    workspaceId: ctx.workspace?.id,
    rows: await stepsIn(ctx, itemId),
  });
};

/** Reads the view and handles the events; has no step type of its own. */
const planner = defineModule({
  id: "planner",
  reads: [WORKFLOW_STEPS_VIEW],
  events: {
    subscribes: {
      [WORKFLOW_EVENTS.stepReached]: listen,
      [WORKFLOW_EVENTS.stepFinished]: listen,
      [WORKFLOW_EVENTS.runEnded]: listen,
    },
  },
});
/** Declares nothing. */
const loner = defineModule({ id: "loner" });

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

/** Waits until `check` holds, or fails after a few seconds. */
async function eventually(check: () => boolean | Promise<boolean>) {
  const deadline = Date.now() + 5_000;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error("condition not reached");
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

describe("what modules read of running workflows", () => {
  let database: TestDatabase;
  let cache: Cache;
  let app: FastifyInstance;
  let orgA: string;
  let orgB: string;
  /** The home workspace of every item here. */
  let room: string;
  let team: string;
  const cookies: Record<string, string> = {};
  const ids: Record<string, string> = {};

  const db = () => database.client.db;
  const idOf = (name: string) => ids[name] as string;

  const byAnyone: Step = { type: "studio/edit", performer: { kind: "anyone" } };
  const byTeam = (): Step => ({
    type: "studio/edit",
    performer: { kind: "team", teamId: team },
  });
  const byManager = (): Step => ({
    type: "studio/edit",
    performer: { kind: "assigned", teamId: team },
  });
  const bySystem: Step = { type: "studio/copy" };
  const approval: Step = {
    type: "core/approve",
    performer: { kind: "anyone" },
    returnTo: 2,
  };

  const call = (
    who: string,
    method: "GET" | "POST" | "PUT" | "DELETE",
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

  const invite = async (name: string, role: "owner" | "member") => {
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

  /** A new item in the room, by Cat, whose workflow is "create" and `steps`. */
  const itemWith = async (...steps: Step[]): Promise<At> => {
    const input = { title: "The item", typeId: await typeWith(...steps) };
    const { id } = await done("Cat", "POST", "/api/items", input, room);
    return stepOf(id as string);
  };

  const url = ({ itemId, stepId }: At, move: string) =>
    `/api/items/${itemId}/workflow/steps/${stepId}/${move}`;
  const claim = (who: string, at: At) => done(who, "POST", url(at, "claim"));
  const finish = async (
    who: string,
    at: At,
    outcome = "done",
    note?: string,
  ) => {
    const input = { outcome, ...(note === undefined ? {} : { note }) };
    await done(who, "POST", url(at, "finish"), input);
    return stepOf(at.itemId);
  };
  const except = async (
    at: At,
    kind: string,
    fields: Record<string, unknown> = {},
  ) => {
    const input = { kind, reason: "Because", ...fields };
    await done("Owner", "POST", url(at, "exception"), input);
    return stepOf(at.itemId);
  };

  /** The `ctx` of a module: for the request of `who`, or a job's. */
  const ctxOf = (moduleId: string, who?: string, orgId = orgA) =>
    createModuleContext({
      services: { db: db(), cache },
      registry: app.modules,
      moduleId,
      orgId,
      ...(who ? { user: { id: idOf(who), role: "member" as const } } : {}),
      log: quietLog,
    });
  const fail = (at: At, who?: string) =>
    ctxOf("studio", who).workflows.report({
      ...at,
      outcome: "failed",
      note: "The disk is full",
    });

  /** Runs `query` as a person, by name, or as a job of the organization. */
  const readAs = (reader: string, query: SQL, orgId = orgA) =>
    withOrgContext(db(), orgId, async (tx) => {
      await tx.execute(
        reader === "job"
          ? sql`select set_config('app.whole_org', 'on', true)`
          : sql`select set_config('app.user_id', ${idOf(reader)}, true)`,
      );
      return (await tx.execute<Record<string, unknown>>(query)).rows;
    });

  /** The view's rows of an item. */
  const viewed = (itemId: string, reader = "job", orgId = orgA) =>
    readAs(
      reader,
      sql`select * from core.workflow_steps_view where item_id = ${itemId}`,
      orgId,
    );

  /** The events of workflows that wait in the outbox, which forgets them. */
  const emitted = async (orgId = orgA) =>
    (
      await readAs(
        "job",
        sql`with gone as (
              delete from core.outbox
               where kind = 'event' and name like 'workflows.%'
              returning seq, body
            ) select body from gone order by seq`,
        orgId,
      )
    ).map(({ body }) => body as EventEnvelope<Record<string, unknown>>);

  /** The same in short, such as `finished 2 done` and `ended rejected`. */
  const moves = async () =>
    (await emitted()).map(({ name, payload }) =>
      [
        name.split(".").at(-1),
        payload["position"],
        payload["outcome"],
        payload["state"],
      ]
        .filter((part) => part !== undefined)
        .join(" "),
    );

  beforeAll(async () => {
    database = await createTestDatabase();
    cache = await createTestCache();
    await syncMultiTenant(db(), true);
    app = buildTestApp(database.client, cache, { multiTenant: true }, {}, [
      studio,
      planner,
      loner,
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
    room = (await done("Owner", "POST", `${BASE}/workspaces`, { name: "Room" }))
      .id;
    const { roles } = (await done(
      "Owner",
      "GET",
      `${BASE}/workspace-roles`,
    )) as { roles: { id: string; key: string }[] };
    // Cat is a member of the room; Ann and Ben are in no workspace.
    for (const name of ["Ann", "Ben", "Cat"]) await invite(name, "member");
    await done("Owner", "POST", `${BASE}/workspaces/1/members`, {
      userId: idOf("Cat"),
      roleId: roles.find(({ key }) => key === "contributor")?.id,
    });
    team = (await done("Owner", "POST", "/api/teams", { name: "Makers" })).team
      .id;
    await done("Owner", "POST", `/api/teams/${team}/members`, {
      userIds: [idOf("Ann"), idOf("Ben")],
    });
    orgB = (
      await done("Owner", "POST", "/api/organizations", {
        name: "Beta",
        slug: "beta",
      })
    ).orgId;
    await done("Owner", "POST", "/api/session/organization", { orgId: orgB });
    await invite("Outsider", "owner");
    await done("Owner", "POST", "/api/session/organization", { orgId: orgA });
    for (const orgId of [orgA, orgB]) {
      for (const { id } of app.modules.modules) {
        await setModuleEnabled(
          { db: db(), cache },
          app.modules,
          orgId,
          id,
          true,
        );
      }
    }
  }, 60_000);

  afterAll(async () => {
    await app?.close();
    cache?.disconnect();
    await database?.drop();
  });

  describe("the view of the steps that items are at", () => {
    it("has one row for the step, with who has it or whose turn it is", async () => {
      const at = await itemWith(byTeam());
      const [row, ...others] = await viewed(at.itemId);
      expect(others).toEqual([]);
      expect(Object.keys(row ?? {})).toEqual([
        "org_id",
        "id",
        "item_id",
        "step_type",
        "position",
        "state",
        "holder_id",
        "team_id",
        "entered_at",
        "step_name",
      ]);
      const waiting = {
        org_id: orgA,
        id: at.stepId,
        item_id: at.itemId,
        step_type: "studio/edit",
        position: 2,
        state: "waiting",
        holder_id: null,
        team_id: team,
        step_name: null,
      };
      expect(row).toMatchObject(waiting);
      const [{ entered_at }] = (await readAs(
        "job",
        sql`select entered_at from core.workflow_run_steps where id = ${at.stepId}`,
      )) as [Record<string, unknown>];
      expect(row?.["entered_at"]).toEqual(entered_at);

      await claim("Ann", at);
      expect(await viewed(at.itemId)).toEqual([
        { ...row, state: "claimed", holder_id: idOf("Ann"), team_id: null },
      ]);
      await done("Ann", "POST", url(at, "release"));
      expect(await viewed(at.itemId)).toEqual([row]);
    });

    it("names no team for a step its members do not take themselves", async () => {
      for (const step of [byManager(), byAnyone, bySystem]) {
        const { itemId } = await itemWith(step);
        expect(await viewed(itemId)).toMatchObject([
          { state: "waiting", holder_id: null, team_id: null },
        ]);
      }
    });

    it("shows a failed step as nobody's, until it is started again", async () => {
      const at = await itemWith(byTeam());
      await claim("Ann", at);
      await fail(at, "Ann");
      expect(await viewed(at.itemId)).toMatchObject([
        { id: at.stepId, state: "failed", holder_id: null, team_id: null },
      ]);
      await done("Owner", "POST", url(at, "again"));
      const rows = await viewed(at.itemId);
      expect(rows).toMatchObject([
        { state: "claimed", holder_id: idOf("Ann") },
      ]);
      expect(rows[0]?.["id"]).not.toBe(at.stepId);
    });

    it("leaves out a step once it is finished", async () => {
      const at = await itemWith(byAnyone, approval);
      await claim("Ann", at);
      const next = await finish("Ann", at);
      expect(await viewed(at.itemId)).toMatchObject([
        { id: next.stepId, step_type: "core/approve", position: 3 },
      ]);
      await claim("Ann", next);
      await finish("Ann", next, "reject", "Not this one");
      expect(await viewed(at.itemId)).toEqual([]);
      await except(next, "lift", { to: 2 });
      expect(await viewed(at.itemId)).toMatchObject([{ position: 2 }]);
      await except(await stepOf(at.itemId), "cancel");
      expect(await viewed(at.itemId)).toEqual([]);
    });

    it("leaves out an item in the trash until it is restored", async () => {
      const { itemId } = await itemWith(byAnyone);
      const before = await viewed(itemId);
      expect(before).toHaveLength(1);
      await done("Owner", "POST", `/api/items/${itemId}/trash`);
      for (const reader of ["Owner", "Cat", "job"]) {
        expect(await viewed(itemId, reader)).toEqual([]);
      }
      await done("Owner", "POST", `/api/items/${itemId}/restore`);
      expect(await viewed(itemId)).toEqual(before);
    });

    it("shows whoever sees the item its step, also in no workspace", async () => {
      const at = await itemWith(byTeam());
      const rows = await viewed(at.itemId);
      expect(rows).toHaveLength(1);
      for (const reader of ["Owner", "Cat", "Ann"]) {
        expect(await viewed(at.itemId, reader)).toEqual(rows);
      }
    });

    it("never shows another organization's steps", async () => {
      const at = await itemWith(byTeam());
      // The owner of both, a member of Alpha alone, and Beta's own.
      for (const reader of ["Owner", "Cat", "Outsider", "job"]) {
        expect(await viewed(at.itemId, reader, orgB)).toEqual([]);
        expect(
          await readAs(
            reader,
            sql`select count(*)::int as n from core.workflow_steps_view`,
            orgB,
          ),
        ).toEqual([{ n: 0 }]);
      }
      // With no organization set, it is empty.
      const { rows } = await db().execute<{ n: number }>(
        sql`select count(*)::int as n from core.workflow_steps_view`,
      );
      expect(rows[0]?.n).toBe(0);
    });

    it("runs as its reader and cannot be written through", async () => {
      const { rows } = await db().execute<{ options: string[] }>(
        sql`select reloptions as options from pg_class where oid = 'core.workflow_steps_view'::regclass`,
      );
      expect(rows[0]?.options).toEqual(["security_invoker=true"]);
      const at = await itemWith(byAnyone);
      for (const statement of [
        sql`update core.workflow_steps_view set state = 'claimed' where id = ${at.stepId}`,
        sql`delete from core.workflow_steps_view where id = ${at.stepId}`,
      ]) {
        // Not a view PostgreSQL can write through.
        await expect(readAs("Owner", statement)).rejects.toMatchObject({
          cause: { code: "55000" },
        });
      }
    });

    it("is there for a module that lists it under reads", async () => {
      const at = await itemWith(byAnyone);
      expect(await stepsIn(ctxOf("planner", "Ann"), at.itemId)).toEqual([
        { step_type: "studio/edit", state: "waiting" },
      ]);
      expect(await stepsIn(ctxOf("planner", "Owner", orgB), at.itemId)).toEqual(
        [],
      );
      expect(await ctxOf("loner").reads(WORKFLOW_STEPS_VIEW)).toBeNull();
    });
  });

  describe("the events of a workflow", () => {
    beforeEach(async () => {
      await emitted();
    });

    it("say that the item was created, and what step it reached", async () => {
      const at = await itemWith(byTeam());
      const events = await emitted();
      expect(events).toMatchObject([
        {
          name: "workflows.step.finished",
          version: 1,
          orgId: orgA,
          actor: { type: "user", id: idOf("Cat") },
          workspaceId: room,
          payload: {
            itemId: at.itemId,
            stepType: "core/create",
            position: 1,
            outcome: "created",
          },
        },
        {
          name: "workflows.step.reached",
          version: 1,
          orgId: orgA,
          actor: { type: "user", id: idOf("Cat") },
          workspaceId: room,
          payload: {
            itemId: at.itemId,
            stepId: at.stepId,
            stepType: "studio/edit",
            position: 2,
          },
        },
      ]);
      const [created, reached] = events.map(({ payload }) => payload);
      expect(workflowStepFinishedEventPayload.strict().parse(created)).toEqual(
        created,
      );
      expect(workflowStepEventPayload.strict().parse(reached)).toEqual(reached);
      const [step] = await readAs(
        "job",
        sql`select id from core.workflow_run_steps
             where item_id = ${at.itemId} and position = 1`,
      );
      expect(created?.["stepId"]).toBe(step?.["id"]);
    });

    it("come once for a step that is finished, with its outcome", async () => {
      const at = await itemWith(byAnyone, byAnyone);
      await claim("Ann", at);
      await emitted();
      const next = await finish("Ann", at, "cut_short", "Too long");
      const events = await emitted();
      expect(events).toMatchObject([
        {
          name: "workflows.step.finished",
          actor: { type: "user", id: idOf("Ann") },
          workspaceId: room,
          payload: { ...at, position: 2, outcome: "cut_short" },
        },
        {
          name: "workflows.step.reached",
          payload: { ...next, position: 3 },
        },
      ]);
      // The note stays in the item's history.
      expect(JSON.stringify(events)).not.toContain("Too long");

      await claim("Ben", next);
      await finish("Ben", next);
      const last = await emitted();
      expect(last).toMatchObject([
        { payload: { ...next, outcome: "done" } },
        {
          name: "workflows.run.ended",
          actor: { type: "user", id: idOf("Ben") },
          workspaceId: room,
          payload: { itemId: at.itemId, state: "done" },
        },
      ]);
      expect(
        workflowRunEndedEventPayload.strict().safeParse(last[1]?.payload)
          .success,
      ).toBe(true);
    });

    it("end a workflow of create alone at once", async () => {
      await itemWith();
      expect(await moves()).toEqual(["finished 1 created", "ended done"]);
    });

    it("come for each item of a batch, in the order of its steps", async () => {
      const typeId = await typeWith(byAnyone);
      const made = await done(
        "Cat",
        "POST",
        "/api/items/batch",
        { items: ["One", "Two", "Three"].map((title) => ({ title, typeId })) },
        room,
      );
      const events = await emitted();
      expect(events).toHaveLength(6);
      for (const { id } of made.items as { id: string }[]) {
        expect(
          events
            .filter(({ payload }) => payload["itemId"] === id)
            .map(({ name }) => name),
        ).toEqual([WORKFLOW_EVENTS.stepFinished, WORKFLOW_EVENTS.stepReached]);
      }
    });

    it("follow an approval back, to a rejection, and on once it is lifted", async () => {
      const first = await itemWith(byAnyone, approval);
      await claim("Ann", first);
      let at = await finish("Ann", first);
      await claim("Ben", at);
      await emitted();
      at = await finish("Ben", at, "return", "Again");
      // Ann has it back at once, which the item reached all the same.
      expect(await moves()).toEqual(["finished 3 return", "reached 2"]);
      at = await finish("Ann", at);
      await emitted();
      await finish("Ben", at, "reject", "No");
      expect(await moves()).toEqual(["finished 3 reject", "ended rejected"]);
      await except(at, "lift", { to: 3 });
      expect(await moves()).toEqual(["reached 3"]);
    });

    it("pass by an approval that counts already", async () => {
      let at = await itemWith(byAnyone, approval, byAnyone);
      await claim("Ann", at);
      at = await finish("Ann", at);
      await claim("Ben", at);
      at = await finish("Ben", at, "approve_with_changes", "Shorter");
      await emitted();
      await finish("Ann", at);
      expect(await moves()).toEqual(["finished 2 done", "reached 4"]);
    });

    it("name no outcome for a step a manager took the item from", async () => {
      let at = await itemWith(byAnyone, byAnyone);
      await emitted();
      at = await except(at, "skip");
      expect(await moves()).toEqual(["reached 3"]);
      at = await except(at, "back", { to: 2 });
      expect(await moves()).toEqual(["reached 2"]);
      await except(at, "cancel");
      expect(await moves()).toEqual(["ended cancelled"]);

      at = await itemWith(byAnyone);
      await emitted();
      await except(at, "skip");
      expect(await moves()).toEqual(["ended done"]);
    });

    it("are not sent while the item stays at the step", async () => {
      const at = await itemWith(byManager());
      await emitted();
      await done("Owner", "PUT", url(at, "assignee"), { userId: idOf("Ann") });
      await done("Ann", "POST", url(at, "release"));
      await except(at, "give", { userId: idOf("Ben") });
      await fail(at, "Ben");
      expect(await emitted()).toEqual([]);
      // Started again, it is another step.
      await done("Owner", "POST", url(at, "again"));
      const [reached, ...others] = await emitted();
      expect(others).toEqual([]);
      expect(reached?.payload).toMatchObject(await stepOf(at.itemId));
      expect(reached?.payload["stepId"]).not.toBe(at.stepId);
    });

    it("are nobody's for a step the system does", async () => {
      const at = await itemWith(bySystem, byAnyone);
      await emitted();
      await ctxOf("studio", "Cat").workflows.report({
        ...at,
        outcome: "copied",
      });
      expect(await emitted()).toMatchObject([
        { actor: { type: "system" }, payload: { outcome: "copied" } },
        { actor: { type: "system" }, payload: { position: 3 } },
      ]);
    });

    it("are not sent when the move is refused or rolls back", async () => {
      const at = await itemWith(byAnyone);
      await claim("Ann", at);
      const typeId = await typeWith(byAnyone);
      await emitted();
      const refused = await call("Ben", "POST", url(at, "finish"), {
        outcome: "done",
      });
      expect(refused.statusCode).toBe(403);

      const ctx = ctxOf("studio", "Ann");
      const items = (await ctx.capability<Items>("items")) as Items;
      let inside = 0;
      await expect(
        ctx.db.tx(async (tx) => {
          await ctx.workflows.report({ ...at, outcome: "done" }, tx);
          await items.create({ title: "Undone", typeId }, tx);
          const { rows } = await tx.execute(
            sql`select 1 from core.outbox where name like 'workflows.%'`,
          );
          inside = rows.length;
          throw new Error("roll back");
        }),
      ).rejects.toThrow("roll back");
      expect(inside).toBeGreaterThanOrEqual(2);
      expect(await emitted()).toEqual([]);
    });
  });

  describe("a module that handles the events", () => {
    let connection: ReturnType<typeof createQueueConnection>;
    let runtime: ModuleRuntime;

    beforeAll(async () => {
      for (const orgId of [orgA, orgB]) {
        await withOrgContext(db(), orgId, (tx) =>
          tx.execute(sql`delete from core.outbox`),
        );
      }
      connection = createQueueConnection(serviceUrls().cacheUrl);
      runtime = createModuleRuntime({
        services: { db: db(), cache },
        registry: app.modules,
        connection,
        log: quietLog,
        prefix: `test-${randomBytes(6).toString("hex")}`,
        pollMs: 50,
      });
      runtime.start();
    });

    afterAll(async () => {
      await runtime?.close();
      connection?.disconnect();
    });

    it("hears of each move once, in the item's home workspace, and reads the view", async () => {
      heard.length = 0;
      const at = await itemWith(byAnyone);
      await eventually(() => heard.length === 2);
      await claim("Ann", at);
      await finish("Ann", at);
      await eventually(() => heard.length === 4);
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(heard.map(({ event }) => event.name).sort()).toEqual([
        "workflows.run.ended",
        "workflows.step.finished",
        "workflows.step.finished",
        "workflows.step.reached",
      ]);
      for (const { orgId, workspaceId, event } of heard) {
        expect({ orgId, workspaceId }).toEqual({
          orgId: orgA,
          workspaceId: room,
        });
        expect((event.payload as At).itemId).toBe(at.itemId);
      }
      const rowsAt = (name: string) =>
        heard.find(({ event }) => event.name === name)?.rows;
      expect(rowsAt(WORKFLOW_EVENTS.stepReached)).toEqual([
        { step_type: "studio/edit", state: "waiting" },
      ]);
      expect(rowsAt(WORKFLOW_EVENTS.runEnded)).toEqual([]);
    });
  });
});
