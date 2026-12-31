// What a module reports about the steps of its own types, and the steps the
// system does (#173; module contract, section 14): who may report, a report
// that joins the module's transaction, a step that fails, and a module that is
// told of a step in the outbox, also after it was off.
import { randomBytes, randomUUID } from "node:crypto";
import {
  type Cache,
  type ModuleRuntime,
  type RuntimeLogger,
  type SystemStep,
  type SystemStepHandler,
  createModuleContext,
  createModuleRuntime,
  createQueueConnection,
  defineModule,
  defineWorkflowStep,
  migrateModules,
  openSetup,
  setModuleEnabled,
  syncMultiTenant,
  withOrgContext,
} from "@mediaapp/core/host";
import type {
  ItemWorkflow,
  WorkflowMoveEntry,
  WorkflowReport,
} from "@mediaapp/shared";
import { sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import * as z from "zod";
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
const STEP_JOB = "core.workflow-step";

interface Told {
  orgId: string;
  workspaceId: string | undefined;
  hasUser: boolean;
  step: SystemStep;
}

/** Every time the module was told of a step of the system. */
const told: Told[] = [];
/** What the module does with it. */
let copy: SystemStepHandler = () => undefined;

/** Has cards that point at items, and two step types. Only tests install it. */
const boards = defineModule({
  id: "boards",
  migrations: new URL("./fixtures/module-migrations/boards/", import.meta.url),
  workflowSteps: [
    defineWorkflowStep({
      id: "edit",
      name: "boards.steps.edit",
      performedBy: "person",
      outcomes: ["done", "cut_short"],
    }),
    defineWorkflowStep({
      id: "copy",
      name: "boards.steps.copy",
      performedBy: "system",
      settings: z.strictObject({ shelf: z.string().max(20) }),
      outcomes: ["copied"],
      run: (ctx, step) => {
        told.push({
          orgId: ctx.org.id,
          workspaceId: ctx.workspace?.id,
          hasUser: ctx.user !== undefined,
          step,
        });
        return copy(ctx, step);
      },
    }),
  ],
});
const desk = defineModule({
  id: "desk",
  workflowSteps: [
    defineWorkflowStep({
      id: "check",
      name: "desk.steps.check",
      performedBy: "person",
      outcomes: ["done"],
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

/** Waits until `check` holds, or fails after a few seconds. */
async function eventually(check: () => boolean | Promise<boolean>) {
  const deadline = Date.now() + 5_000;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error("condition not reached");
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

/** Gives the workers time to pick up anything that should not arrive. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 300));

describe("what a module reports about a workflow", () => {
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

  const byAnyone: Step = { type: "boards/edit", performer: { kind: "anyone" } };
  const byTeam = (): Step => ({
    type: "boards/edit",
    performer: { kind: "team", teamId: team },
  });
  const bySystem: Step = { type: "boards/copy", settings: { shelf: "North" } };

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

  const enable = (orgId: string, moduleId: string, enabled = true) =>
    setModuleEnabled(
      { db: db(), cache },
      app.modules,
      orgId,
      moduleId,
      enabled,
    );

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

  const workflowOf = async (itemId: string, who = "Cat") =>
    (await done(who, "GET", `/api/items/${itemId}/workflow`))
      .workflow as ItemWorkflow;
  const stepOf = async (itemId: string): Promise<At> => ({
    itemId,
    stepId: (await workflowOf(itemId)).step?.id as string,
  });

  /** A new item in the room whose workflow is "create" and `steps`. */
  const itemWith = async (...steps: Step[]): Promise<At> => {
    const typeId = await typeWith(...steps);
    const input = { title: "The item", typeId };
    const { id } = await done("Cat", "POST", "/api/items", input, room);
    return stepOf(id as string);
  };

  const url = ({ itemId, stepId }: At, move: string) =>
    `/api/items/${itemId}/workflow/steps/${stepId}/${move}`;
  const claim = (who: string, at: At) => call(who, "POST", url(at, "claim"));
  const again = (who: string, at: At) => call(who, "POST", url(at, "again"));
  const finish = (who: string, at: At, outcome = "done") =>
    call(who, "POST", url(at, "finish"), { outcome });
  const except = (
    who: string,
    at: At,
    kind: string,
    fields: Record<string, unknown> = {},
  ) =>
    call(who, "POST", url(at, "exception"), {
      kind,
      reason: "Because",
      ...fields,
    });

  /** An item whose second step Ann has. */
  const withAnn = async (...after: Step[]) => {
    const at = await itemWith(byAnyone, ...after);
    expect((await claim("Ann", at)).statusCode).toBe(200);
    return at;
  };

  /** The module's `ctx`: for the request of `who`, or without one, a job's. */
  const ctxOf = (who?: string, moduleId = "boards", orgId = orgA) =>
    createModuleContext({
      services: { db: db(), cache },
      registry: app.modules,
      moduleId,
      orgId,
      ...(who ? { user: { id: idOf(who), role: "member" as const } } : {}),
      log: quietLog,
    });
  const report = (
    who: string | undefined,
    at: At,
    outcome = "done",
    fields: Partial<WorkflowReport> = {},
  ) => ctxOf(who).workflows.report({ ...at, outcome, ...fields });
  const failed = (at: At, note = "The shelf is full") =>
    report("Ann", at, "failed", { note });

  const rowsOf = async (statement: ReturnType<typeof sql>, orgId = orgA) =>
    withOrgContext(db(), orgId, async (tx) => {
      await tx.execute(sql`select set_config('app.whole_org', 'on', true)`);
      return (await tx.execute(statement)).rows;
    });

  /** What a report could have written, the outbox included. */
  const everything = () =>
    rowsOf(sql`
      select 'run' as kind, to_jsonb(r) as row from core.workflow_runs r
      union all
      select 'step', to_jsonb(s) from core.workflow_run_steps s
      union all
      select 'history', to_jsonb(h) from core.workflow_history h
      union all
      select 'outbox', to_jsonb(o) - 'available_at' from core.outbox o
      union all
      select 'card', to_jsonb(c) from boards.card c
      order by 1, 2`);

  /** Expects a refusal, and that it changes nothing. */
  const refused = async (
    code: string,
    ask: () => Promise<unknown>,
    status?: number,
  ) => {
    const before = await everything();
    const answer = await ask().then(
      (response) => {
        const { statusCode, body } = response as {
          statusCode?: number;
          body?: string;
        };
        return body === undefined
          ? { status: 0, code: "accepted" }
          : { status: statusCode, code: JSON.parse(body).code as string };
      },
      (error: { status?: number; code?: string }) => ({
        status: error.status,
        code: error.code,
      }),
    );
    expect(answer.code).toBe(code);
    if (status !== undefined) expect(answer.status).toBe(status);
    expect(await everything()).toEqual(before);
  };

  const historyOf = async (itemId: string) => {
    const { entries } = (await done(
      "Cat",
      "GET",
      `/api/items/${itemId}/workflow/history`,
    )) as { entries: WorkflowMoveEntry[] };
    return entries
      .map(({ position, action, actorId, system, outcome, note }) => ({
        position,
        action,
        actorId,
        system,
        outcome,
        note,
      }))
      .reverse();
  };

  beforeAll(async () => {
    database = await createTestDatabase();
    cache = await createTestCache();
    await syncMultiTenant(db(), true);
    app = buildTestApp(database.client, cache, { multiTenant: true }, {}, [
      boards,
      desk,
    ]);
    await migrateModules(database.client, app.modules.modules);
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
    await enable(orgA, "boards");
    await enable(orgA, "desk");
    room = (await done("Owner", "POST", `${BASE}/workspaces`, { name: "Room" }))
      .id;
    const { roles } = (await done(
      "Owner",
      "GET",
      `${BASE}/workspace-roles`,
    )) as { roles: { id: string; key: string }[] };
    const roleId = (key: string) =>
      roles.find((role) => role.key === key)?.id as string;
    await invite("Admin", "admin");
    for (const name of ["Ann", "Ben", "Cat", "Chief", "Rival"]) {
      await invite(name, "member");
    }
    // Chief manages the room, and nothing else; Rival, another workspace.
    await done("Owner", "POST", `${BASE}/workspaces`, { name: "Hall" });
    for (const [number, name, key] of [
      [1, "Cat", "contributor"],
      [1, "Chief", "manager"],
      [2, "Rival", "manager"],
    ] as const) {
      await done("Owner", "POST", `${BASE}/workspaces/${number}/members`, {
        userId: idOf(name),
        roleId: roleId(key),
      });
    }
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
    await enable(orgB, "boards");
    await done("Owner", "POST", "/api/session/organization", { orgId: orgB });
    await invite("Outsider", "owner");
    await done("Owner", "POST", "/api/session/organization", { orgId: orgA });
  }, 60_000);

  afterAll(async () => {
    await app?.close();
    cache?.disconnect();
    await database?.drop();
  });

  describe("a step a person performs", () => {
    it("is finished for the person who acts, and the next one waits", async () => {
      const at = await withAnn(byAnyone);
      await report("Ann", at, "cut_short", { note: " The tape ended " });
      expect(await workflowOf(at.itemId)).toMatchObject({
        state: "running",
        step: { position: 3, waits: "not_taken" },
      });
      expect((await historyOf(at.itemId)).at(-1)).toEqual({
        position: 2,
        action: "finished",
        actorId: idOf("Ann"),
        system: false,
        outcome: "cut_short",
        note: "The tape ended",
      });
    });

    it("is reported by a job for the person it names", async () => {
      const at = await withAnn();
      await refused("error.workflow.not_holder", () => report(undefined, at));
      await refused("error.workflow.not_holder", () =>
        report(undefined, at, "done", { userId: idOf("Ben") }),
      );
      await report(undefined, at, "done", { userId: idOf("Ann") });
      expect(await workflowOf(at.itemId)).toMatchObject({
        state: "done",
        end: { userId: idOf("Ann"), system: false },
      });
    });

    it("is never reported by a request for somebody else", async () => {
      const at = await withAnn();
      await expect(
        report("Ben", at, "done", { userId: idOf("Ann") }),
      ).rejects.toThrow("reports for the request's user");
      expect((await workflowOf(at.itemId)).state).toBe("running");
    });

    it("is refused for who does not hold it, as finishing it is", async () => {
      const waiting = await itemWith(byTeam());
      await refused(
        "error.workflow.not_holder",
        () => report("Ann", waiting),
        403,
      );
      const held = await withAnn();
      for (const who of ["Ben", "Cat", "Owner", "Chief"]) {
        await refused("error.workflow.not_holder", () => report(who, held));
      }
      // Ann had it by her team, and has left that.
      expect((await claim("Ann", waiting)).statusCode).toBe(200);
      await done("Owner", "DELETE", `/api/teams/${team}/members/${ids["Ann"]}`);
      try {
        await refused("error.workflow.not_holder", () =>
          report("Ann", waiting),
        );
        await refused("error.workflow.not_holder", () => failed(waiting));
      } finally {
        await done("Owner", "POST", `/api/teams/${team}/members`, {
          userIds: [idOf("Ann")],
        });
      }
    });

    it("is reported once, when two reports come together", async () => {
      const at = await withAnn(byAnyone);
      const answers = await Promise.allSettled([
        report("Ann", at),
        report("Ann", at, "cut_short"),
      ]);
      expect(answers.map(({ status }) => status).sort()).toEqual([
        "fulfilled",
        "rejected",
      ]);
      expect((await workflowOf(at.itemId)).step?.position).toBe(3);
      await refused("error.workflow.step_finished", () => report("Ann", at));
    });
  });

  describe("is refused", () => {
    it("for a step type the module does not declare", async () => {
      for (const step of [
        { type: "desk/check", performer: { kind: "anyone" } },
        { type: "core/approve", performer: { kind: "anyone" }, returnTo: 1 },
      ]) {
        const at = await itemWith(step);
        expect((await claim("Ann", at)).statusCode).toBe(200);
        for (const outcome of ["done", "approve"]) {
          await refused(
            "error.workflow.step_not_declared",
            () => report("Ann", at, outcome),
            403,
          );
        }
        await refused("error.workflow.step_not_declared", () => failed(at));
      }
    });

    it("for an outcome the type does not have, and a failure without a reason", async () => {
      const at = await withAnn();
      await refused(
        "error.workflow.outcome_unknown",
        () => report("Ann", at, "copied"),
        409,
      );
      for (const note of [undefined, "", "  "]) {
        await refused("error.workflow.note_required", () =>
          report("Ann", at, "failed", note === undefined ? {} : { note }),
        );
      }
      for (const fields of [
        { note: "x".repeat(2001) },
        { itemId: "nothing" },
        { more: true },
      ]) {
        await refused("error.request.invalid", () =>
          report("Ann", at, "done", fields),
        );
      }
    });

    it("for a step the item is not at", async () => {
      const at = await withAnn(byAnyone);
      const other = await withAnn();
      for (const wrong of [
        { ...at, stepId: randomUUID() },
        { ...at, stepId: other.stepId },
      ]) {
        await refused(
          "error.workflow.step_not_found",
          () => report("Ann", wrong),
          404,
        );
      }
      await refused("error.item.not_found", () =>
        report("Ann", { ...at, itemId: randomUUID() }),
      );
      await report("Ann", at);
      await refused("error.workflow.step_finished", () => report("Ann", at));
      expect((await except("Chief", other, "cancel")).statusCode).toBe(200);
      await refused("error.workflow.not_running", () => report("Ann", other));
    });

    it("for an item in the trash", async () => {
      const at = await withAnn();
      await done("Owner", "POST", `/api/items/${at.itemId}/trash`);
      await refused("error.item.trashed", () => report("Ann", at), 409);
    });

    it("for a module that is off", async () => {
      const at = await withAnn();
      await enable(orgA, "boards", false);
      try {
        await refused("error.module.disabled", () => report("Ann", at), 403);
        await refused("error.module.disabled", () => failed(at));
      } finally {
        await enable(orgA, "boards");
      }
      await report("Ann", at);
      expect((await workflowOf(at.itemId)).state).toBe("done");
    });

    it("from another organization", async () => {
      const at = await withAnn();
      for (const who of ["Ann", undefined]) {
        await refused(
          "error.item.not_found",
          () =>
            ctxOf(who, "boards", orgB).workflows.report({
              ...at,
              outcome: "done",
              ...(who ? {} : { userId: idOf("Ann") }),
            }),
          404,
        );
      }
    });
  });

  describe("inside the module's transaction", () => {
    const addCard = (itemId: string) =>
      sql`insert into boards.card (org_id, item_id, status) values (${orgA}, ${itemId}, 'done')`;
    const cardsOf = async (itemId: string) =>
      (await rowsOf(sql`select 1 from boards.card where item_id = ${itemId}`))
        .length;

    it("commits with the module's own changes", async () => {
      const at = await withAnn(bySystem);
      const ctx = ctxOf("Ann");
      await ctx.db.tx(async (tx) => {
        await tx.execute(addCard(at.itemId));
        await ctx.workflows.report({ ...at, outcome: "done" }, tx);
      });
      expect(await cardsOf(at.itemId)).toBe(1);
      const { step } = await workflowOf(at.itemId);
      expect(step).toMatchObject({ position: 3, holder: null, waits: null });
      // The module is told of its step in the same transaction.
      expect(
        await rowsOf(
          sql`select body->'data' as data from core.outbox
               where name = ${STEP_JOB} and body->'data'->>'itemId' = ${at.itemId}`,
        ),
      ).toEqual([
        { data: { moduleId: "boards", itemId: at.itemId, stepId: step?.id } },
      ]);
    });

    for (const outcome of ["done", "failed"]) {
      it(`leaves nothing when that rolls back, for ${outcome}`, async () => {
        const at = await withAnn(bySystem);
        const before = await everything();
        const ctx = ctxOf("Ann");
        let inside: unknown[] = [];
        await expect(
          ctx.db.tx(async (tx) => {
            await tx.execute(addCard(at.itemId));
            await ctx.workflows.report({ ...at, outcome, note: "Why" }, tx);
            inside = (await tx.execute(sql`select 1 from core.outbox`)).rows;
            throw new Error("roll back");
          }),
        ).rejects.toThrow("roll back");
        expect(inside.length).toBeGreaterThan(
          before.filter(({ kind }) => kind === "outbox").length,
        );
        expect(await everything()).toEqual(before);
      });
    }

    it("lets the module go on after a refusal", async () => {
      const at = await withAnn();
      const ctx = ctxOf("Ben");
      await ctx.db.tx(async (tx) => {
        await expect(
          ctx.workflows.report({ ...at, outcome: "done" }, tx),
        ).rejects.toMatchObject({ code: "error.workflow.not_holder" });
        await tx.execute(addCard(at.itemId));
      });
      expect(await cardsOf(at.itemId)).toBe(1);
      expect((await workflowOf(at.itemId)).step?.id).toBe(at.stepId);
    });

    it("must be given the transaction that is open", async () => {
      const at = await withAnn();
      const ctx = ctxOf("Ann");
      const input = { ...at, outcome: "done" };
      let earlier: object | undefined;
      await ctx.db.tx(async (tx) => {
        earlier = tx;
        await expect(ctx.workflows.report(input)).rejects.toThrow(
          "must be given the transaction",
        );
      });
      await expect(ctx.workflows.report(input, earlier)).rejects.toThrow(
        "ctx.workflows.report joins only the transaction ctx.db.tx has open",
      );
      expect((await workflowOf(at.itemId)).state).toBe("running");
    });
  });

  describe("a step that failed", () => {
    /** The notifications of `type` that wait in the outbox about an item. */
    const sentAbout = async (itemId: string, type: string) =>
      (
        await rowsOf(
          sql`select body->'data' as data from core.outbox
               where body->'data'->>'type' = ${`core.${type}`}
                 and body->'data'->>'groupKey' = ${`core.item:${itemId}`}
               order by seq`,
        )
      ).map(({ data }) => data as Record<string, unknown> & { to: string[] });

    it("shows as failed with the reason, and the item waits there", async () => {
      const at = await withAnn(byAnyone);
      await failed(at);
      const seen = await workflowOf(at.itemId, "Ann");
      expect(seen).toMatchObject({
        state: "running",
        position: 2,
        exceptions: null,
        step: {
          id: at.stepId,
          holder: null,
          waits: "failed",
          failure: { note: "The shelf is full" },
          actions: {
            claim: false,
            release: false,
            assign: null,
            finish: [],
            again: false,
          },
        },
      });
      expect(await workflowOf(at.itemId, "Chief")).toMatchObject({
        step: { actions: { finish: [], again: true } },
        exceptions: { stepId: at.stepId, kinds: ["back", "skip", "cancel"] },
      });
      expect((await historyOf(at.itemId)).at(-1)).toEqual({
        position: 2,
        action: "failed",
        actorId: idOf("Ann"),
        system: false,
        outcome: null,
        note: "The shelf is full",
      });
    });

    it("tells the managers of the item's home workspace, and nobody else", async () => {
      const at = await withAnn();
      await failed(at);
      const sent = await sentAbout(at.itemId, "workflow_step_failed");
      expect(sent).toEqual([
        expect.objectContaining({
          teams: [],
          actorId: null,
          params: { item: "The item", step: 2, note: "The shelf is full" },
          target: { route: "item", params: { itemId: at.itemId } },
          workspaceId: room,
        }),
      ]);
      expect(sent[0]?.to.sort()).toEqual(
        ["Owner", "Admin", "Chief"].map(idOf).sort(),
      );
      // A step with a name of its own is named.
      const named = await itemWith({ ...byAnyone, name: "The boards" });
      expect((await claim("Ann", named)).statusCode).toBe(200);
      await failed(named);
      expect(
        (await sentAbout(named.itemId, "workflow_step_failed"))[0]?.params,
      ).toMatchObject({ step: 2, stepName: "The boards" });
    });

    it("is not reported by hand", async () => {
      const at = await withAnn();
      await refused("error.workflow.outcome_unknown", () =>
        finish("Ann", at, "failed"),
      );
      const { step } = await workflowOf(at.itemId, "Ann");
      expect(step?.actions.finish.map(({ outcome }) => outcome)).toEqual([
        "done",
        "cut_short",
      ]);
    });

    it("takes nothing but what a manager does about it", async () => {
      const at = await withAnn();
      await failed(at);
      const code = "error.workflow.step_failed";
      await refused(code, () => claim("Ann", at), 409);
      await refused(code, () => call("Ann", "POST", url(at, "release")));
      await refused(code, () => finish("Ann", at));
      await refused(code, () => report("Ann", at));
      await refused(code, () => failed(at));
      await refused(code, () =>
        except("Chief", at, "give", { userId: idOf("Ben") }),
      );
    });

    it("is run again by a manager, for whoever had it", async () => {
      const at = await withAnn();
      await refused("error.workflow.step_not_failed", () => again("Chief", at));
      await failed(at);
      for (const who of ["Ann", "Cat", "Rival"]) {
        await refused("error.workflow.not_manager", () => again(who, at), 403);
      }
      await refused("error.item.not_found", () => again("Outsider", at), 404);
      const response = await again("Chief", at);
      expect(response.statusCode).toBe(200);
      const run = response.json();
      expect(run).toMatchObject({
        state: "running",
        step: { position: 2, holder: { userId: idOf("Ann"), active: true } },
      });
      expect(run.step.id).not.toBe(at.stepId);
      expect(await sentAbout(at.itemId, "workflow_step_given")).toEqual([
        expect.objectContaining({ to: [idOf("Ann")], actorId: idOf("Chief") }),
      ]);
      expect(
        (await historyOf(at.itemId)).map(({ action, actorId }) => [
          action,
          actorId,
        ]),
      ).toEqual([
        ["claimed", idOf("Ann")],
        ["failed", idOf("Ann")],
        ["run_again", idOf("Chief")],
        ["assigned", null],
      ]);
      // The one that failed is over; the new one is done as any other.
      await refused("error.workflow.step_finished", () => report("Ann", at));
      await refused("error.workflow.step_finished", () => again("Chief", at));
      await report("Ann", await stepOf(at.itemId));
      expect((await workflowOf(at.itemId)).state).toBe("done");
    });

    it("waits for its team again, when whoever had it cannot do it", async () => {
      const at = await itemWith(byTeam());
      const given = await except("Chief", at, "give", { userId: idOf("Cat") });
      expect(given.statusCode).toBe(200);
      await report("Cat", at, "failed", { note: "No" });
      expect((await again("Chief", at)).json().step.holder).toBeNull();
      expect(
        (await sentAbout(at.itemId, "workflow_team_waiting")).length,
      ).toBeGreaterThan(1);
    });

    it("is skipped, moved back from and cancelled as any step", async () => {
      const skipped = await withAnn(byAnyone);
      await failed(skipped);
      expect((await except("Chief", skipped, "skip")).statusCode).toBe(200);
      expect(await workflowOf(skipped.itemId)).toMatchObject({
        position: 3,
        step: { waits: "not_taken", failure: null },
        steps: [{}, { skipped: true }, { skipped: false }],
      });

      const back = await withAnn();
      await failed(back);
      const moved = await except("Chief", back, "back", { to: 1 });
      expect(moved.json().step).toMatchObject({
        position: 1,
        holder: { userId: idOf("Cat") },
      });

      const cancelled = await withAnn();
      await failed(cancelled);
      expect((await except("Chief", cancelled, "cancel")).json()).toMatchObject(
        { state: "cancelled", step: null },
      );
      await refused("error.workflow.not_running", () =>
        again("Chief", cancelled),
      );
    });

    it("asks no manager to choose someone, when whoever had it leaves", async () => {
      const at = await itemWith(byTeam());
      expect((await claim("Ann", at)).statusCode).toBe(200);
      await failed(at);
      await done("Owner", "DELETE", `/api/teams/${team}/members/${ids["Ann"]}`);
      await done("Owner", "POST", `/api/teams/${team}/members`, {
        userIds: [idOf("Ann")],
      });
      expect(await sentAbout(at.itemId, "workflow_needs_manager")).toEqual([]);
    });

    it("takes nothing while its item is in the trash", async () => {
      const at = await withAnn();
      await failed(at);
      await done("Owner", "POST", `/api/items/${at.itemId}/trash`);
      expect(await workflowOf(at.itemId, "Chief")).toMatchObject({
        step: { waits: "trashed", actions: { again: false } },
        exceptions: null,
      });
      await refused("error.item.trashed", () => again("Chief", at));
    });
  });

  it("turns a module on for which more steps wait than one statement can tell of", async () => {
    // PostgreSQL takes 65,535 parameters, and a job has five.
    const copies = 13_200;
    const as = (method: "POST" | "PUT", at: string, body: object) =>
      done("Outsider", method, at, { ...body });
    const { id: typeId } = await as("POST", "/api/items/types", { name: "T" });
    const { id } = await as("POST", "/api/workflows", {
      typeId,
      steps: [{ type: "core/create", performer: { kind: "anyone" } }, bySystem],
    });
    await as("PUT", `/api/workflows/${id}/active`, { active: true });
    await enable(orgB, "boards", false);
    try {
      for (const statement of [
        sql`insert into core.items (org_id, title, type_id, workspace_id)
            select ${orgB}, 'Item ' || n, ${typeId}, w.id
              from core.workspaces w, generate_series(1, ${copies}::int) n
             where w.org_id = ${orgB} and w.number = 0`,
        sql`insert into core.workflow_runs
              (id, org_id, item_id, definition_id, version, state, position)
            select gen_random_uuid(), org_id, id, ${id}, 1, 'running', 2
              from core.items where type_id = ${typeId}`,
        sql`insert into core.workflow_run_steps
              (org_id, run_id, item_id, position, state)
            select org_id, id, item_id, 2, 'waiting'
              from core.workflow_runs where definition_id = ${id}`,
      ]) {
        await rowsOf(statement, orgB);
      }
      // Statistics that make PostgreSQL take the steps for a single row, as
      // autovacuum leaves them: it passes over a table as small as the
      // definitions' steps.
      await database.client.pool.query(
        "analyze core.workflow_run_steps, core.workflow_runs, core.items",
      );
      await enable(orgB, "boards");
      expect(
        await rowsOf(
          sql`select count(*)::int as jobs,
                     count(distinct body->'data'->>'stepId')::int as steps
                from core.outbox
               where org_id = ${orgB} and name = ${STEP_JOB}`,
          orgB,
        ),
      ).toEqual([{ jobs: copies, steps: copies }]);
    } finally {
      // Later tests turn it off and on here too, and must not wait for these.
      await rowsOf(
        sql`update core.workflow_run_steps
               set state = 'cancelled', finished_at = now()
             where org_id = ${orgB} and finished_at is null`,
        orgB,
      );
      await enable(orgB, "boards");
      await rowsOf(sql`delete from core.outbox where org_id = ${orgB}`, orgB);
    }
  }, 60_000);

  describe("a step the system performs", () => {
    const prefix = `test-${randomBytes(6).toString("hex")}`;
    let connection: ReturnType<typeof createQueueConnection>;
    let runtime: ModuleRuntime;

    const toldOf = (itemId: string) =>
      told.filter(({ step }) => step.itemId === itemId);
    const untilTold = (itemId: string, times = 1) =>
      eventually(() => toldOf(itemId).length >= times);
    const outboxEmpty = async () =>
      (await rowsOf(sql`select 1 from core.outbox`)).length === 0;
    const untilState = (itemId: string, state: ItemWorkflow["state"]) =>
      eventually(async () => (await workflowOf(itemId)).state === state);
    const copied: SystemStepHandler = (ctx, { itemId, stepId }) =>
      ctx.workflows.report({ itemId, stepId, outcome: "copied" });

    beforeAll(async () => {
      for (const orgId of [orgA, orgB]) {
        await rowsOf(sql`delete from core.outbox`, orgId);
      }
      connection = createQueueConnection(serviceUrls().cacheUrl);
      runtime = createModuleRuntime({
        services: { db: db(), cache },
        registry: app.modules,
        connection,
        log: quietLog,
        prefix,
        pollMs: 20,
      });
      runtime.start();
    });

    beforeEach(() => {
      copy = () => undefined;
    });

    afterAll(async () => {
      await runtime?.close();
      connection?.disconnect();
    });

    it("is told to its module once, which finishes it", async () => {
      copy = copied;
      const at = await withAnn(bySystem);
      expect((await finish("Ann", at)).statusCode).toBe(200);
      await untilState(at.itemId, "done");
      await settle();
      expect(toldOf(at.itemId)).toEqual([
        {
          orgId: orgA,
          workspaceId: room,
          hasUser: false,
          step: {
            itemId: at.itemId,
            stepId: expect.any(String),
            settings: { shelf: "North" },
          },
        },
      ]);
      expect((await workflowOf(at.itemId)).end).toMatchObject({
        userId: null,
        system: true,
        note: null,
      });
      expect((await historyOf(at.itemId)).at(-1)).toEqual({
        position: 3,
        action: "finished",
        actorId: null,
        system: true,
        outcome: "copied",
        note: null,
      });
    });

    it("can be reported later, and a repeated job reports once", async () => {
      const at = await itemWith(bySystem, byAnyone);
      await untilTold(at.itemId);
      expect((await workflowOf(at.itemId)).step).toMatchObject({
        id: at.stepId,
        waits: null,
        holder: null,
      });
      // Nobody's move, also when it is a person's request that reports it.
      await report("Ann", at, "copied");
      await eventually(outboxEmpty);
      await refused("error.workflow.step_finished", () =>
        report(undefined, at, "copied"),
      );
      expect((await historyOf(at.itemId)).at(-1)).toMatchObject({
        action: "finished",
        actorId: null,
        system: true,
      });
      const id = randomUUID();
      const job = { id, orgId: orgA, name: STEP_JOB, resumed: false };
      const body = { ...job, data: { moduleId: "boards", ...at } };
      await rowsOf(
        sql`insert into core.outbox (id, org_id, kind, name, body)
            values (${id}, ${orgA}, 'job', ${STEP_JOB}, ${JSON.stringify(body)}::jsonb)`,
      );
      await eventually(outboxEmpty);
      await settle();
      expect(toldOf(at.itemId)).toHaveLength(1);
      expect((await workflowOf(at.itemId)).step?.position).toBe(3);
    });

    it("fails with a reason, and is told again when a manager runs it again", async () => {
      copy = (ctx, { itemId, stepId }) =>
        ctx.workflows.report({
          itemId,
          stepId,
          outcome: "failed",
          note: "The shelf is full",
        });
      const at = await itemWith(bySystem);
      await eventually(
        async () => (await workflowOf(at.itemId)).step?.waits === "failed",
      );
      expect(await workflowOf(at.itemId, "Chief")).toMatchObject({
        step: {
          failure: { note: "The shelf is full" },
          actions: { again: true },
        },
        exceptions: { kinds: ["back", "skip", "cancel"] },
      });
      // Delivered to the inbox of each manager, and of nobody else.
      const received = async () => {
        const got: string[] = [];
        for (const [name, userId] of Object.entries(ids)) {
          const { rows } = await withOrgContext(db(), orgA, async (tx) => {
            await tx.execute(
              sql`select set_config('app.user_id', ${userId}, true)`,
            );
            return tx.execute(
              sql`select 1 from core.notifications
                   where type = 'core.workflow_step_failed'
                     and group_key = ${`core.item:${at.itemId}`}`,
            );
          });
          got.push(...rows.map(() => name));
        }
        return got.sort();
      };
      await eventually(async () => (await received()).length === 3);
      expect(await received()).toEqual(["Admin", "Chief", "Owner"]);

      copy = copied;
      const run = await again("Chief", at);
      expect(run.json().step).toMatchObject({ position: 2, holder: null });
      await untilState(at.itemId, "done");
      const stepIds = toldOf(at.itemId).map(({ step }) => step.stepId);
      expect(stepIds).toEqual([at.stepId, run.json().step.id]);
    });

    it("fails without a reason once its module has thrown for the last time", async () => {
      copy = () => {
        throw new Error("no connection to the shelf");
      };
      const at = await itemWith(bySystem);
      await untilTold(at.itemId);
      expect((await workflowOf(at.itemId)).step?.waits).toBeNull();
      // The next attempt is the last, without waiting for those between.
      const delayedJob = async () => {
        const jobs = `${prefix}:jobs`;
        for (const id of await connection.zrange(`${jobs}:delayed`, 0, -1)) {
          const data = await connection.hget(`${jobs}:${id}`, "data");
          if (data?.includes(at.stepId)) return `${jobs}:${id}`;
        }
        return undefined;
      };
      await eventually(async () => (await delayedJob()) !== undefined);
      await connection.hset((await delayedJob()) ?? "", "atm", 4);
      await eventually(
        async () => (await workflowOf(at.itemId)).step?.waits === "failed",
      );
      expect((await workflowOf(at.itemId)).step?.failure).toEqual({
        note: null,
      });
      expect((await historyOf(at.itemId)).at(-1)).toMatchObject({
        action: "failed",
        actorId: null,
        system: true,
        note: null,
      });
      // Nothing is left that a restart would read and fail a step with.
      await eventually(
        async () => (await connection.zcard(`${prefix}:jobs:failed`)) === 0,
      );
      expect((await except("Chief", at, "skip")).json().state).toBe("done");
    });

    it("waits while its module is off, and is told when that is on again", async () => {
      copy = copied;
      const at = await withAnn(bySystem);
      await enable(orgA, "boards", false);
      let step: ItemWorkflow["step"];
      try {
        // The item reaches it by a manager's exception, as the module is off.
        expect((await except("Chief", at, "skip")).statusCode).toBe(200);
        await eventually(outboxEmpty);
        await settle();
        ({ step } = await workflowOf(at.itemId));
        expect(step).toMatchObject({ position: 3, waits: "module_off" });
        expect(toldOf(at.itemId)).toEqual([]);
        // Another organization, which turns it on, is told of nothing here.
        await enable(orgB, "boards", false);
        await enable(orgB, "boards");
        await eventually(outboxEmpty);
        await settle();
        expect(toldOf(at.itemId)).toEqual([]);
      } finally {
        await enable(orgA, "boards");
      }
      await untilState(at.itemId, "done");
      await settle();
      expect(toldOf(at.itemId).map((one) => one.step.stepId)).toEqual([
        step?.id,
      ]);
    });

    it("is told again when its module was turned off before it reported", async () => {
      const at = await itemWith(bySystem);
      await untilTold(at.itemId);
      await enable(orgA, "boards", false);
      copy = copied;
      try {
        // The relay takes the job of turning it off out of the outbox.
        await eventually(outboxEmpty);
        await refused("error.module.disabled", () =>
          report(undefined, at, "copied"),
        );
      } finally {
        await enable(orgA, "boards");
      }
      await untilState(at.itemId, "done");
      expect(toldOf(at.itemId)).toHaveLength(2);
    });

    it("waits while its item is in the trash, and is told when that is back", async () => {
      copy = copied;
      const at = await withAnn(bySystem);
      await enable(orgA, "boards", false);
      try {
        expect((await except("Chief", at, "skip")).statusCode).toBe(200);
        await eventually(outboxEmpty);
        await done("Owner", "POST", `/api/items/${at.itemId}/trash`);
      } finally {
        await enable(orgA, "boards");
      }
      await eventually(outboxEmpty);
      await settle();
      expect(toldOf(at.itemId)).toEqual([]);
      await done("Owner", "POST", `/api/items/${at.itemId}/restore`);
      await untilState(at.itemId, "done");
      expect(toldOf(at.itemId)).toHaveLength(1);
    });
  });
});
