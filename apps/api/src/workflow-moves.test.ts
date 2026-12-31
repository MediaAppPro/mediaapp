// Doing the steps of a running workflow (#173): who may take a step, give it
// back, name who does it and finish it, where each outcome of an approval
// takes the item, what each move writes, and that nobody else, in this
// organization or another, changes anything.
import {
  type Cache,
  type RuntimeLogger,
  createModuleContext,
  defineModule,
  defineWorkflowStep,
  openSetup,
  setModuleEnabled,
  syncMultiTenant,
  withOrgContext,
  workflowRunsOf,
} from "@mediaapp/core/host";
import {
  WORKFLOW_NOTE_MAX,
  WORKSPACE_HEADER,
  type ItemWorkflow,
  type WorkflowMovePage,
  type WorkflowRun,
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

/** Steps that are not an approval. Only tests install these. */
const studio = defineModule({
  id: "studio",
  workflowSteps: [
    defineWorkflowStep({
      id: "edit",
      name: "studio.steps.edit",
      performedBy: "person",
      // "return" is here only a word: core moves back for its own approval.
      outcomes: ["done", "cut_short", "return"],
      page: "/studio/edits",
    }),
    defineWorkflowStep({
      id: "copy",
      name: "studio.steps.copy",
      performedBy: "system",
      run: () => undefined,
      outcomes: ["copied"],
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

type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
type Actor = { userId: string } | "whole-organization";
type Step = Record<string, unknown>;

/** The status and code of a refusal. */
const refusals = {
  claimNotAllowed: [403, "error.workflow.claim_not_allowed"],
  taken: [409, "error.workflow.step_taken"],
  notHolder: [403, "error.workflow.not_holder"],
  notManager: [403, "error.workflow.not_manager"],
  assignNotAllowed: [409, "error.workflow.assign_not_allowed"],
  notInTeam: [409, "error.workflow.not_in_team"],
  outcomeUnknown: [409, "error.workflow.outcome_unknown"],
  noteRequired: [400, "error.workflow.note_required"],
  noPerson: [409, "error.workflow.no_person"],
  cannotOpen: [409, "error.workflow.cannot_open"],
  moveNotAllowed: [409, "error.workflow.move_not_allowed"],
  notRejected: [409, "error.workflow.not_rejected"],
  invalid: [400, "error.request.invalid"],
  notRunning: [409, "error.workflow.not_running"],
  finished: [409, "error.workflow.step_finished"],
  notFound: [404, "error.workflow.step_not_found"],
  noItem: [404, "error.item.not_found"],
  trashed: [409, "error.item.trashed"],
} as const;

describe("doing the steps of a workflow", () => {
  let database: TestDatabase;
  let cache: Cache;
  let app: FastifyInstance;
  let orgA: string;
  let orgB: string;
  let news: string;
  let studioRoom: string;
  /** Ann and Ben. */
  let team: string;
  const cookies: Record<string, string> = {};
  const ids: Record<string, string> = {};

  const db = () => database.client.db;
  const idOf = (name: string) => ids[name] as string;

  const edit = (performer: Step): Step => ({ type: "studio/edit", performer });
  const byAnyone = edit({ kind: "anyone" });
  const byTeam = (teamId = team) => edit({ kind: "team", teamId });
  const byManager = (teamId = team) => edit({ kind: "assigned", teamId });
  const byPerson = (name: string, exceptions: Step[] = []) =>
    edit({ kind: "person", userId: idOf(name), exceptions });

  const approval = (
    returnTo: number,
    performer: Step = { kind: "anyone" },
  ): Step => ({ type: "core/approve", performer, returnTo });

  const inOrg = <T>(
    orgId: string,
    actor: Actor,
    work: Parameters<typeof withOrgContext<T>>[2],
  ) =>
    withOrgContext<T>(db(), orgId, async (tx) => {
      await tx.execute(
        actor === "whole-organization"
          ? sql`select set_config('app.whole_org', 'on', true)`
          : sql`select set_config('app.user_id', ${actor.userId}, true)`,
      );
      return work(tx);
    });

  /** The rows a statement returns or changes, or the code it fails with. */
  const run = (
    orgId: string,
    actor: Actor,
    statement: ReturnType<typeof sql>,
  ) =>
    inOrg(orgId, actor, (tx) => tx.execute(statement)).then(
      ({ rowCount }) => rowCount,
      (error: { cause?: { code?: string } }) => error.cause?.code,
    );

  const rowsOf = async (statement: ReturnType<typeof sql>) =>
    (await inOrg(orgA, "whole-organization", (tx) => tx.execute(statement)))
      .rows;

  const call = (
    who: string,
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
        ...(workspace ? { [WORKSPACE_HEADER]: workspace } : {}),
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

  const newTeam = async (name: string, ...members: string[]) => {
    const { id } = (await done("Owner", "POST", "/api/teams", { name })).team;
    await done("Owner", "POST", `/api/teams/${id}/members`, {
      userIds: members.map(idOf),
    });
    return id as string;
  };

  let types = 0;
  /** A new item type whose workflow is "create" and `steps`, required. */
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
    for (const number of [0, 1]) {
      await done(
        "Owner",
        "PUT",
        `${BASE}/workspaces/${number}/workflow-settings/${typeId}`,
        { mode: "required" },
      );
    }
    return typeId;
  };

  const workflowOf = async (itemId: string, who = "Cat") =>
    (await done(who, "GET", `/api/items/${itemId}/workflow`))
      .workflow as ItemWorkflow;

  interface At {
    itemId: string;
    stepId: string;
  }

  /** A new item of `typeId`, at its second step. */
  const itemOf = async (
    typeId: string,
    input: Step = {},
    workspace?: string,
  ): Promise<At> => {
    const { id: itemId } = await done(
      "Owner",
      "POST",
      "/api/items",
      { title: "An item", typeId, ...input },
      workspace,
    );
    return { itemId, stepId: (await workflowOf(itemId)).step?.id as string };
  };

  /** A new item whose workflow is "create" and `steps`. */
  const itemWith = async (...steps: Step[]) => itemOf(await typeWith(...steps));

  const url = ({ itemId, stepId }: At, move: string) =>
    `/api/items/${itemId}/workflow/steps/${stepId}/${move}`;
  const claim = (who: string, at: At) => call(who, "POST", url(at, "claim"));
  const release = (who: string, at: At) =>
    call(who, "POST", url(at, "release"));
  const assign = (who: string, at: At, to: string) =>
    call(who, "PUT", url(at, "assignee"), { userId: ids[to] ?? to });
  /** An exception, by default with the reason "Because". */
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
  const give = (who: string, at: At, to: string) =>
    except(who, at, "give", { userId: ids[to] ?? to });
  const finish = (who: string, at: At, outcome = "done", note?: string) =>
    call(who, "POST", url(at, "finish"), {
      outcome,
      ...(note === undefined ? {} : { note }),
    });

  type Response = Awaited<ReturnType<typeof call>>;

  /** Expects a change to be made, and gives the workflow after it. */
  const made = async (response: Promise<Response>): Promise<WorkflowRun> => {
    const { statusCode, body } = await response;
    expect([statusCode, statusCode === 200 ? "" : body]).toEqual([200, ""]);
    return JSON.parse(body) as WorkflowRun;
  };

  const everything = () =>
    rowsOf(sql`
      select 'run' as kind, to_jsonb(r) as row from core.workflow_runs r
      union all
      select 'step', to_jsonb(s) from core.workflow_run_steps s
      union all
      select 'history', to_jsonb(h) from core.workflow_history h
      order by 1, 2`);

  /** Expects a refusal, and that it changes nothing. */
  const refused = async (
    as: keyof typeof refusals,
    ask: () => Promise<Response>,
  ) => {
    const before = await everything();
    const response = await ask();
    expect([response.statusCode, response.json().code]).toEqual([
      ...refusals[as],
    ]);
    expect(await everything()).toEqual(before);
    return response;
  };

  const holder = (name: string, active = true) => ({
    userId: idOf(name),
    active,
  });

  /** What the history of an item says, oldest first. */
  const historyOf = async (itemId: string) =>
    (
      await rowsOf(
        sql`select position, action, actor_id, details,
                   at > now() - interval '1 minute' as recent
              from core.workflow_history where item_id = ${itemId}
             order by seq`,
      )
    ).map(({ position, action, actor_id: actorId, details, recent }) => {
      expect(recent).toBe(true);
      return [position, action, actorId, details];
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
    await invite("Admin", "admin");
    for (const name of ["Ann", "Ben", "Cat", "Chief"]) {
      await invite(name, "member");
    }
    studioRoom = (
      await done("Owner", "POST", `${BASE}/workspaces`, { name: "Studio" })
    ).id;
    // Chief manages Studio, and nothing else.
    const { roles } = await done("Owner", "GET", `${BASE}/workspace-roles`);
    await done("Owner", "POST", `${BASE}/workspaces/1/members`, {
      userId: ids["Chief"],
      roleId: (roles as { id: string; key: string }[]).find(
        ({ key }) => key === "manager",
      )?.id,
    });
    news = (
      await done("Owner", "POST", "/api/items/programmes", { name: "News" })
    ).id;
    team = await newTeam("Makers", "Ann", "Ben");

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

  afterAll(async () => {
    await app?.close();
    cache?.disconnect();
    await database?.drop();
  });

  describe("taking a step", () => {
    it("is for the members of its team, owners and admins being no exception", async () => {
      const at = await itemWith(byTeam());
      expect(await workflowOf(at.itemId)).toMatchObject({
        id: expect.any(String),
        state: "running",
        step: {
          id: at.stepId,
          position: 2,
          type: "studio/edit",
          holder: null,
        },
      });
      for (const who of ["Cat", "Admin", "Owner"]) {
        await refused("claimNotAllowed", () => claim(who, at));
      }
      const run = await made(claim("Ann", at));
      expect(run.step).toMatchObject({ id: at.stepId, holder: holder("Ann") });
      expect(await workflowOf(at.itemId)).toMatchObject(run);
      expect(await historyOf(at.itemId)).toEqual([
        [2, "claimed", idOf("Ann"), {}],
      ]);
    });

    it("is for nobody while its team is archived", async () => {
      const old = await newTeam("Old", "Ann");
      const at = await itemWith(byTeam(old));
      await done("Owner", "PATCH", `/api/teams/${old}`, { archived: true });
      await refused("claimNotAllowed", () => claim("Ann", at));
      await done("Owner", "PATCH", `/api/teams/${old}`, { archived: false });
      await made(claim("Ann", at));
    });

    it("is for whoever can open the item, where anyone does it", async () => {
      const at = await itemWith(byAnyone);
      const run = await made(claim("Cat", at));
      expect(run.step?.holder).toEqual(holder("Cat"));
    });

    it("is for nobody where a manager chooses, or the system does it", async () => {
      const chosen = await itemWith(byManager());
      const system = await itemWith({ type: "studio/copy" });
      for (const who of ["Ann", "Owner"]) {
        await refused("claimNotAllowed", () => claim(who, chosen));
        await refused("claimNotAllowed", () => claim(who, system));
      }
    });

    it("is refused once somebody has it, also to them", async () => {
      const at = await itemWith(byTeam());
      await made(claim("Ann", at));
      await refused("taken", () => claim("Ben", at));
      await refused("taken", () => claim("Ann", at));
      // Someone who may not take it learns only that.
      await refused("claimNotAllowed", () => claim("Cat", at));
    });

    it("succeeds for one of two people who take it at once", async () => {
      const typeId = await typeWith(byTeam());
      for (let round = 0; round < 5; round += 1) {
        const at = await itemOf(typeId);
        const answers = await Promise.all([claim("Ann", at), claim("Ben", at)]);
        expect(answers.map(({ statusCode }) => statusCode).sort()).toEqual([
          200, 409,
        ]);
        const lost = answers.find(({ statusCode }) => statusCode === 409);
        expect(lost?.json().code).toBe(refusals.taken[1]);
        const winner = answers[0]?.statusCode === 200 ? "Ann" : "Ben";
        expect((await workflowOf(at.itemId)).step?.holder).toEqual(
          holder(winner),
        );
        expect(await historyOf(at.itemId)).toHaveLength(1);
      }
    });
  });

  describe("giving a step back", () => {
    it("lets it wait again, for whoever may take it", async () => {
      const at = await itemWith(byTeam());
      await refused("notHolder", () => release("Ann", at));
      await made(claim("Ann", at));
      for (const who of ["Ben", "Owner"]) {
        await refused("notHolder", () => release(who, at));
      }
      const run = await made(release("Ann", at));
      expect(run.step).toMatchObject({ id: at.stepId, holder: null });
      await made(claim("Ben", at));
      expect(await historyOf(at.itemId)).toEqual([
        [2, "claimed", idOf("Ann"), {}],
        [2, "released", idOf("Ann"), {}],
        [2, "claimed", idOf("Ben"), {}],
      ]);
    });
  });

  describe("naming who does a step", () => {
    it("is for the managers of the item's home workspace", async () => {
      const typeId = await typeWith(byManager());
      const inMain = await itemOf(typeId);
      const inStudio = await itemOf(typeId, {}, studioRoom);
      // Chief manages Studio, not the main workspace.
      for (const [who, at] of [
        ["Chief", inMain],
        ["Ann", inMain],
        ["Ann", inStudio],
      ] as const) {
        await refused("notManager", () => assign(who, at, "Ann"));
      }
      for (const [who, at] of [
        ["Chief", inStudio],
        ["Admin", inMain],
      ] as const) {
        const run = await made(assign(who, at, "Ann"));
        expect(run.step?.holder).toEqual(holder("Ann"));
        expect(await historyOf(at.itemId)).toEqual([
          [2, "assigned", idOf(who), { userId: idOf("Ann") }],
        ]);
      }
      // An item that moves is managed where it is.
      await done("Owner", "POST", `/api/items/${inMain.itemId}/move`, {
        workspaceId: studioRoom,
      });
      await made(assign("Chief", inMain, "Ben"));
    });

    it("can name another person until the step is finished", async () => {
      const at = await itemWith(byManager(), byAnyone);
      await made(assign("Owner", at, "Ann"));
      const run = await made(assign("Owner", at, "Ben"));
      expect(run.step?.holder).toEqual(holder("Ben"));
      // The same person again is no change.
      await made(assign("Owner", at, "Ben"));
      await refused("notHolder", () => finish("Ann", at));
      // Given back, it waits for a manager again.
      await made(release("Ben", at));
      await refused("claimNotAllowed", () => claim("Ben", at));
      await made(assign("Owner", at, "Ann"));
      await made(finish("Ann", at));
      await refused("finished", () => assign("Owner", at, "Ben"));
      expect(await historyOf(at.itemId)).toEqual([
        [2, "assigned", idOf("Owner"), { userId: idOf("Ann") }],
        [
          2,
          "assigned",
          idOf("Owner"),
          { userId: idOf("Ben"), from: idOf("Ann") },
        ],
        [2, "released", idOf("Ben"), {}],
        [2, "assigned", idOf("Owner"), { userId: idOf("Ann") }],
        [2, "finished", idOf("Ann"), { outcome: "done" }],
      ]);
    });

    it("names only a member of the step's team, while it is not archived", async () => {
      const old = await newTeam("Older", "Ann");
      const at = await itemWith(byManager(old));
      for (const name of ["Ben", "Owner", "Outsider", crypto.randomUUID()]) {
        await refused("notInTeam", () => assign("Owner", at, name));
      }
      await done("Owner", "PATCH", `/api/teams/${old}`, { archived: true });
      await refused("notInTeam", () => assign("Owner", at, "Ann"));
    });

    it("is refused where the person is chosen another way", async () => {
      for (const step of [byTeam(), byAnyone, byPerson("Ann")]) {
        const at = await itemWith(step);
        await refused("assignNotAllowed", () => assign("Owner", at, "Ann"));
      }
    });
  });

  describe("a step that is always one person's", () => {
    it("is theirs as soon as it waits, or the one's named for the programme", async () => {
      const typeId = await typeWith(
        byPerson("Ann", [{ programmeId: news, userId: idOf("Ben") }]),
      );
      const plain = await itemOf(typeId);
      const inNews = await itemOf(typeId, { programmeId: news });
      for (const [at, name] of [
        [plain, "Ann"],
        [inNews, "Ben"],
      ] as const) {
        const { step } = await workflowOf(at.itemId);
        expect(step?.holder).toEqual(holder(name));
        // The workflow gave it, not a person.
        expect(await historyOf(at.itemId)).toEqual([
          [2, "assigned", null, { userId: idOf(name) }],
        ]);
      }
      await refused("notHolder", () => finish("Ann", inNews));
      await made(finish("Ben", inNews));
    });

    it("is given when a later step starts, by the item's programme then", async () => {
      const at = await itemWith(
        byAnyone,
        byPerson("Ann", [{ programmeId: news, userId: idOf("Ben") }]),
      );
      await made(claim("Cat", at));
      await done("Owner", "PATCH", `/api/items/${at.itemId}`, {
        programmeId: news,
      });
      const run = await made(finish("Cat", at));
      expect(run.step).toMatchObject({ position: 3, holder: holder("Ben") });
      expect(await historyOf(at.itemId)).toEqual([
        [2, "claimed", idOf("Cat"), {}],
        [2, "finished", idOf("Cat"), { outcome: "done" }],
        [3, "assigned", null, { userId: idOf("Ben") }],
      ]);
    });

    it("waits for them only, once they give it back", async () => {
      const at = await itemWith(byPerson("Ann"));
      expect((await made(release("Ann", at))).step?.holder).toBeNull();
      for (const who of ["Ben", "Owner"]) {
        await refused("claimNotAllowed", () => claim(who, at));
      }
      expect((await made(claim("Ann", at))).step?.holder).toEqual(
        holder("Ann"),
      );
    });
  });

  describe("finishing a step", () => {
    it("starts the next one, and ends the workflow after the last", async () => {
      const at = await itemWith(byAnyone, byTeam());
      await made(claim("Cat", at));
      const next = await made(finish("Cat", at, "cut_short"));
      expect(next).toMatchObject({
        state: "running",
        step: { position: 3, type: "studio/edit", holder: null },
      });
      const last = { itemId: at.itemId, stepId: next.step?.id as string };
      expect(last.stepId).not.toBe(at.stepId);
      await made(claim("Ann", last));
      const ended = await made(finish("Ann", last));
      expect(ended).toEqual({ id: next.id, state: "done", step: null });
      expect(await workflowOf(at.itemId)).toMatchObject(ended);
      expect(
        await rowsOf(
          sql`select r.position as at, r.ended_at is not null as ended,
                     s.position, s.state, s.outcome, s.assignee_id,
                     s.finished_at is not null as finished
                from core.workflow_runs r
                join core.workflow_run_steps s on s.run_id = r.id
               where r.item_id = ${at.itemId} order by s.position`,
        ),
      ).toEqual(
        (
          [
            [1, "created", "Owner"],
            [2, "cut_short", "Cat"],
            [3, "done", "Ann"],
          ] as const
        ).map(([position, outcome, name]) => ({
          at: 3,
          ended: true,
          position,
          state: "done",
          outcome,
          assignee_id: idOf(name),
          finished: true,
        })),
      );
    });

    it("is for the person who holds it", async () => {
      const at = await itemWith(byTeam());
      await refused("notHolder", () => finish("Ann", at));
      await made(claim("Ann", at));
      for (const who of ["Ben", "Owner"]) {
        await refused("notHolder", () => finish(who, at));
      }
      await made(finish("Ann", at));
    });

    it("takes only an outcome its step type declares", async () => {
      const at = await itemWith(byAnyone);
      await made(claim("Cat", at));
      for (const outcome of ["copied", "approve", "failed", "Done"]) {
        const response = await refused("outcomeUnknown", () =>
          finish("Cat", at, outcome),
        );
        expect(response.json().params).toEqual({ outcome });
      }
    });

    it("is not possible while the module is off", async () => {
      const at = await itemWith(byAnyone);
      await made(claim("Cat", at));
      const turn = (enabled: boolean) =>
        setModuleEnabled(
          { db: db(), cache },
          app.modules,
          orgA,
          "studio",
          enabled,
        );
      await turn(false);
      try {
        await refused("outcomeUnknown", () => finish("Cat", at));
      } finally {
        await turn(true);
      }
      await made(finish("Cat", at));
    });

    it("counts once when it is sent twice, also at the same person's next step", async () => {
      const at = await itemWith(byPerson("Ann"), byPerson("Ann"));
      const answers = await Promise.all([finish("Ann", at), finish("Ann", at)]);
      expect(answers.map(({ statusCode }) => statusCode).sort()).toEqual([
        200, 409,
      ]);
      expect((await workflowOf(at.itemId)).step).toMatchObject({
        position: 3,
        holder: holder("Ann"),
      });
      await refused("finished", () => finish("Ann", at));
    });
  });

  describe("an approval", () => {
    /** Where an item is now, and who holds that step. */
    const whereIs = async ({ itemId }: At) => {
      const { state, step } = await workflowOf(itemId);
      return [state, step?.position, step?.holder?.userId ?? null];
    };
    const at = (position: number, name?: string) => [
      "running",
      position,
      name ? idOf(name) : null,
    ];

    /** Takes the step an item is at, unless `who` has it, and finishes it. */
    const does = async (
      who: string,
      { itemId }: At,
      outcome = "done",
      note?: string,
    ) => {
      const { step } = await workflowOf(itemId);
      const now = { itemId, stepId: step?.id as string };
      if (!step?.holder) await made(claim(who, now));
      return made(finish(who, now, outcome, note));
    };

    it("lets the next step wait, and ends the workflow after the last", async () => {
      const item = await itemWith(approval(1), byAnyone, approval(3));
      await does("Cat", item, "approve");
      expect(await whereIs(item)).toEqual(at(3));
      await does("Ann", item);
      expect(await does("Ben", item, "approve")).toMatchObject({
        state: "done",
        step: null,
      });
    });

    it("is for the person who holds it, with an outcome it has", async () => {
      const item = await itemWith(approval(1, { kind: "team", teamId: team }));
      await refused("claimNotAllowed", () => claim("Owner", item));
      await made(claim("Ann", item));
      for (const outcome of [
        "approve",
        "approve_with_changes",
        "return",
        "reject",
      ]) {
        for (const who of ["Ben", "Owner"]) {
          await refused("notHolder", () => finish(who, item, outcome, "Why"));
        }
      }
      for (const outcome of ["created", "done", "failed"]) {
        await refused("outcomeUnknown", () =>
          finish("Ann", item, outcome, "Why"),
        );
      }
    });

    it("needs a note that says why, for all but approving", async () => {
      const item = await itemWith(approval(1));
      await made(claim("Cat", item));
      for (const outcome of ["approve_with_changes", "return", "reject"]) {
        for (const note of [undefined, "", " \n "]) {
          const response = await refused("noteRequired", () =>
            finish("Cat", item, outcome, note),
          );
          expect(response.json().params).toEqual({ outcome });
        }
        // The last one is half an emoji, as a text cut at a length can end.
        for (const note of [
          "x".repeat(WORKFLOW_NOTE_MAX + 1),
          "a\u0000b",
          "cut \ud83d",
        ]) {
          await refused("invalid", () => finish("Cat", item, outcome, note));
        }
      }
      const longest = "x".repeat(WORKFLOW_NOTE_MAX);
      await made(finish("Cat", item, "return", ` ${longest} `));
      expect((await historyOf(item.itemId))[1]).toEqual([
        2,
        "finished",
        idOf("Cat"),
        { outcome: "return", note: longest },
      ]);
    });

    it("keeps a note given with approving, or with another step", async () => {
      const item = await itemWith(byAnyone, approval(2));
      await does("Cat", item, "done", "First cut");
      await does("Ann", item, "approve", "Well done");
      expect(
        (await historyOf(item.itemId))
          .filter(([, action]) => action === "finished")
          .map(([, , , details]) => details),
      ).toEqual([
        { outcome: "done", note: "First cut" },
        { outcome: "approve", note: "Well done" },
      ]);
    });

    it("returns the item through the steps in between, and is asked again", async () => {
      const item = await itemWith(
        byTeam(),
        byAnyone,
        byPerson("Ben"),
        approval(2),
      );
      await does("Ann", item);
      await does("Cat", item);
      await does("Ben", item);
      await does("Chief", item, "return", "The sound is off");
      // Each goes to who did it before.
      expect(await whereIs(item)).toEqual(at(2, "Ann"));
      await does("Ann", item);
      expect(await whereIs(item)).toEqual(at(3, "Cat"));
      await does("Cat", item);
      expect(await whereIs(item)).toEqual(at(4, "Ben"));
      await does("Ben", item);
      expect(await whereIs(item)).toEqual(at(5, "Chief"));
      expect((await does("Chief", item, "approve")).state).toBe("done");

      expect(await historyOf(item.itemId)).toEqual([
        [2, "claimed", idOf("Ann"), {}],
        [2, "finished", idOf("Ann"), { outcome: "done" }],
        [3, "claimed", idOf("Cat"), {}],
        [3, "finished", idOf("Cat"), { outcome: "done" }],
        [4, "assigned", null, { userId: idOf("Ben") }],
        [4, "finished", idOf("Ben"), { outcome: "done" }],
        [5, "claimed", idOf("Chief"), {}],
        [
          5,
          "finished",
          idOf("Chief"),
          { outcome: "return", note: "The sound is off" },
        ],
        [2, "assigned", null, { userId: idOf("Ann") }],
        [2, "finished", idOf("Ann"), { outcome: "done" }],
        [3, "assigned", null, { userId: idOf("Cat") }],
        [3, "finished", idOf("Cat"), { outcome: "done" }],
        [4, "assigned", null, { userId: idOf("Ben") }],
        [4, "finished", idOf("Ben"), { outcome: "done" }],
        [5, "assigned", null, { userId: idOf("Chief") }],
        [5, "finished", idOf("Chief"), { outcome: "approve" }],
      ]);
    });

    it("given with changes passes once, and is asked again after a later return", async () => {
      const item = await itemWith(byAnyone, approval(2), approval(2));
      await does("Cat", item);
      await does("Ann", item, "approve_with_changes", "Shorter title");
      expect(await whereIs(item)).toEqual(at(2, "Cat"));
      await does("Cat", item);
      // The first approval passed; the second is asked for the first time.
      expect(await whereIs(item)).toEqual(at(4));
      expect((await historyOf(item.itemId)).slice(-2)).toEqual([
        [2, "finished", idOf("Cat"), { outcome: "done" }],
        [3, "passed", null, {}],
      ]);
      await does("Ben", item, "return", "Not yet");
      await does("Cat", item);
      expect(await whereIs(item)).toEqual(at(3, "Ann"));
      await does("Ann", item, "approve");
      expect(await whereIs(item)).toEqual(at(4, "Ben"));
      await does("Ben", item, "approve");
      expect(
        await rowsOf(
          sql`select state, outcome, assignee_id from core.workflow_run_steps
               where item_id = ${item.itemId} and position = 3
               order by entered_at`,
        ),
      ).toEqual([
        {
          state: "done",
          outcome: "approve_with_changes",
          assignee_id: idOf("Ann"),
        },
        { state: "skipped", outcome: null, assignee_id: null },
        { state: "done", outcome: "approve", assignee_id: idOf("Ann") },
      ]);
    });

    it("given with changes twice in a row passes each, up to the end", async () => {
      const item = await itemWith(byAnyone, approval(2), approval(2));
      await does("Cat", item);
      await does("Ann", item, "approve");
      await does("Ben", item, "approve_with_changes", "Colour");
      await does("Cat", item);
      // Only the approval that was given with changes passes.
      expect(await whereIs(item)).toEqual(at(3, "Ann"));
      await does("Ann", item, "approve_with_changes", "Title");
      expect((await does("Cat", item)).state).toBe("done");
      expect((await historyOf(item.itemId)).slice(-2)).toEqual([
        [3, "passed", null, {}],
        [4, "passed", null, {}],
      ]);
      expect(
        await rowsOf(
          sql`select position, state, ended_at is not null as ended
                from core.workflow_runs where item_id = ${item.itemId}`,
        ),
      ).toEqual([{ position: 4, state: "done", ended: true }]);
    });

    it("lets a returned step wait, once who did it cannot do it", async () => {
      const crew = await newTeam("Cutters", "Ann", "Ben");
      const byCrew = await itemWith(byTeam(crew), approval(2));
      const chosen = await itemWith(byManager(crew), approval(2));
      const kept = await itemWith(byManager(crew), approval(2));
      await does("Ann", byCrew);
      await made(assign("Owner", chosen, "Ann"));
      await does("Ann", chosen);
      await made(assign("Owner", kept, "Ben"));
      await does("Ben", kept);
      await done("Owner", "DELETE", `/api/teams/${crew}/members/${ids["Ann"]}`);
      for (const item of [byCrew, chosen, kept]) {
        await does("Cat", item, "return", "Again");
      }
      expect(await whereIs(byCrew)).toEqual(at(2));
      await does("Ben", byCrew);
      expect(await whereIs(chosen)).toEqual(at(2));
      // A manager's choice stands while the person is in the team.
      expect(await whereIs(kept)).toEqual(at(2, "Ben"));
      await done("Owner", "PATCH", `/api/teams/${crew}`, { archived: true });
      await does("Cat", byCrew, "return", "Once more");
      expect(await whereIs(byCrew)).toEqual(at(2));
    });

    it("lets a returned step wait, once who did it left the organization", async () => {
      await invite("Passing", "member");
      const item = await itemWith(byAnyone, approval(2));
      await does("Passing", item);
      await done("Owner", "DELETE", `${BASE}/members/${ids["Passing"]}`);
      await does("Cat", item, "return", "Again");
      expect(await whereIs(item)).toEqual(at(2));
      await does("Ann", item);
    });

    it("returns one person's step to who it is for now", async () => {
      const item = await itemWith(
        byPerson("Ann", [{ programmeId: news, userId: idOf("Ben") }]),
        approval(2),
      );
      await does("Ann", item);
      await done("Owner", "PATCH", `/api/items/${item.itemId}`, {
        programmeId: news,
      });
      await does("Cat", item, "return", "Now for the news");
      expect(await whereIs(item)).toEqual(at(2, "Ben"));
    });

    it("can return to create, which its creator finishes again", async () => {
      const item = await itemWith(byAnyone, approval(1));
      await does("Cat", item);
      const back = await does("Ann", item, "return", "Wrong subject");
      expect(back.step).toMatchObject({
        position: 1,
        type: "core/create",
        holder: holder("Owner"),
      });
      // The item is the same one, and can be changed meanwhile.
      await done("Owner", "PATCH", `/api/items/${item.itemId}`, {
        title: "Another title",
      });
      await does("Owner", item, "created");
      expect(await whereIs(item)).toEqual(at(2, "Cat"));
      await does("Cat", item);
      expect(await whereIs(item)).toEqual(at(3, "Ann"));
    });

    it("that rejects ends the workflow, and keeps the item", async () => {
      const item = await itemWith(byAnyone, approval(2), byAnyone);
      await does("Cat", item);
      const { step } = await workflowOf(item.itemId);
      const ended = await does("Ann", item, "reject", "Not for us");
      expect(ended).toMatchObject({ state: "rejected", step: null });
      expect(await workflowOf(item.itemId)).toMatchObject(ended);
      const last = { itemId: item.itemId, stepId: step?.id as string };
      for (const move of [
        () => claim("Ann", last),
        () => release("Ann", last),
        () => assign("Owner", last, "Ben"),
        () => finish("Ann", last, "approve"),
      ]) {
        await refused("notRunning", move);
      }
      expect((await historyOf(item.itemId)).at(-1)).toEqual([
        3,
        "finished",
        idOf("Ann"),
        { outcome: "reject", note: "Not for us" },
      ]);
      expect(
        await rowsOf(
          sql`select r.position, r.ended_at is not null as ended,
                     (select count(*)::int from core.workflow_run_steps s
                       where s.run_id = r.id) as steps
                from core.workflow_runs r where r.item_id = ${item.itemId}`,
        ),
      ).toEqual([{ position: 3, ended: true, steps: 3 }]);
      await done("Cat", "GET", `/api/items/${item.itemId}`);
    });

    it("may be of one's own work, which the history shows", async () => {
      const item = await itemWith(byAnyone, approval(2));
      await does("Cat", item);
      await does("Cat", item, "approve");
      expect(await historyOf(item.itemId)).toEqual([
        [2, "claimed", idOf("Cat"), {}],
        [2, "finished", idOf("Cat"), { outcome: "done" }],
        [3, "claimed", idOf("Cat"), {}],
        [3, "finished", idOf("Cat"), { outcome: "approve" }],
      ]);
    });

    it("counts once when two outcomes are sent at once", async () => {
      const item = await itemWith(approval(1), byAnyone);
      await made(claim("Cat", item));
      const answers = await Promise.all([
        finish("Cat", item, "approve"),
        finish("Cat", item, "return", "Again"),
      ]);
      expect(answers.map(({ statusCode }) => statusCode).sort()).toEqual([
        200, 409,
      ]);
      expect(await historyOf(item.itemId)).toHaveLength(
        answers[0]?.statusCode === 200 ? 2 : 3,
      );
    });

    it("is what moves an item back, not an outcome's name", async () => {
      const item = await itemWith(byAnyone, byAnyone);
      await does("Cat", item, "return");
      expect(await whereIs(item)).toEqual(at(3));
    });

    it("of another organization cannot be finished in any way", async () => {
      const item = await itemWith(approval(1));
      await made(claim("Cat", item));
      for (const outcome of [
        "approve",
        "approve_with_changes",
        "return",
        "reject",
      ]) {
        await refused("noItem", () => finish("Outsider", item, outcome, "Why"));
      }
      const before = await everything();
      for (const actor of [
        { userId: idOf("Outsider") },
        "whole-organization",
      ] as const) {
        expect(
          await run(
            orgB,
            actor,
            sql`update core.workflow_runs set state = 'rejected', ended_at = now()`,
          ),
        ).toBe(0);
      }
      expect(await everything()).toEqual(before);
    });
  });

  describe("every change", () => {
    const moves = (at: At) => [
      () => claim("Ann", at),
      () => release("Ann", at),
      () => assign("Owner", at, "Ben"),
      () => finish("Ann", at),
      () => give("Owner", at, "Cat"),
      () => except("Owner", at, "skip"),
      () => except("Owner", at, "back", { to: 1 }),
      () => except("Owner", at, "cancel"),
    ];

    it("is refused once the workflow has ended", async () => {
      const at = await itemWith(byManager());
      await made(assign("Owner", at, "Ann"));
      await made(finish("Ann", at));
      for (const move of moves(at)) await refused("notRunning", move);
    });

    it("is refused for a step of another item, and one that is not there", async () => {
      const at = await itemWith(byTeam());
      const other = await itemWith(byTeam());
      for (const stepId of [other.stepId, crypto.randomUUID()]) {
        const missing = { itemId: at.itemId, stepId };
        for (const move of moves(missing)) await refused("notFound", move);
        await refused("notFound", () =>
          except("Owner", missing, "lift", { to: 2 }),
        );
      }
    });

    it("is refused for an item in the trash, whose workflow is still shown", async () => {
      const at = await itemWith(byTeam());
      await made(claim("Ann", at));
      await done("Owner", "POST", `/api/items/${at.itemId}/trash`);
      for (const move of moves(at)) await refused("trashed", move);
      expect((await workflowOf(at.itemId)).step?.holder).toEqual(holder("Ann"));
      await done("Owner", "POST", `/api/items/${at.itemId}/restore`);
      await made(finish("Ann", at));
    });

    it("needs a session, and comes from the app", async () => {
      const at = await itemWith(byAnyone);
      const before = await everything();
      expect((await claim("Nobody", at)).statusCode).toBe(401);
      const foreign = await app.inject({
        method: "POST",
        url: url(at, "claim"),
        headers: {
          origin: "https://elsewhere.example",
          cookie: cookies["Cat"] ?? "",
        },
      });
      expect(foreign.json().code).toBe("error.request.origin_untrusted");
      expect(await everything()).toEqual(before);
    });

    it("shows no workflow for an item without one", async () => {
      const { id } = await done("Owner", "POST", "/api/items", {
        title: "Plain",
      });
      expect(await done("Cat", "GET", `/api/items/${id}/workflow`)).toEqual({
        workflow: null,
      });
    });
  });

  describe("what the item page reads", () => {
    /** The reason the step waits and what `who` may do with it. */
    const seenBy = async (who: string, { itemId }: At) => {
      const { step } = await workflowOf(itemId, who);
      const { claim, release, assign, finish } = step?.actions ?? {};
      return [
        step?.waits,
        [
          ...(claim ? ["claim"] : []),
          ...(release ? ["release"] : []),
          ...(assign ? ["assign"] : []),
          ...(finish ?? []).map(({ outcome }) => outcome),
        ].join(" "),
      ];
    };
    const outcomes = "release done cut_short return";

    const movesOf = async (itemId: string, cursor?: string, who = "Cat") =>
      (await done(
        who,
        "GET",
        `/api/items/${itemId}/workflow/history${cursor ? `?cursor=${cursor}` : ""}`,
      )) as WorkflowMovePage;

    const turnStudio = (enabled: boolean) =>
      setModuleEnabled(
        { db: db(), cache },
        app.modules,
        orgA,
        "studio",
        enabled,
      );

    it("is every step with who does it, for the item's programme", async () => {
      const typeId = await typeWith(
        byTeam(),
        byPerson("Ann", [{ programmeId: news, userId: idOf("Ben") }]),
        { type: "studio/copy" },
        approval(2, { kind: "assigned", teamId: team }),
      );
      const plain = await itemOf(typeId);
      const inNews = await itemOf(typeId, { programmeId: news });
      const makers = { name: "Makers", archived: false };
      const { steps, position, end } = await workflowOf(plain.itemId);
      expect([position, end]).toEqual([2, null]);
      expect(steps).toEqual([
        {
          position: 1,
          ownName: null,
          type: "core/create",
          moduleId: "core",
          name: "app.workflow.step.create",
          page: null,
          performer: { kind: "anyone", team: null, userId: null, active: true },
          returnTo: null,
          skipped: false,
        },
        {
          position: 2,
          ownName: null,
          type: "studio/edit",
          moduleId: "studio",
          name: "studio.steps.edit",
          page: "/studio/edits",
          performer: { kind: "team", team: makers, userId: null, active: true },
          returnTo: null,
          skipped: false,
        },
        {
          position: 3,
          ownName: null,
          type: "studio/edit",
          moduleId: "studio",
          name: "studio.steps.edit",
          page: "/studio/edits",
          performer: {
            kind: "person",
            team: null,
            userId: idOf("Ann"),
            active: true,
          },
          returnTo: null,
          skipped: false,
        },
        {
          position: 4,
          ownName: null,
          type: "studio/copy",
          moduleId: "studio",
          name: "studio.steps.copy",
          page: null,
          performer: null,
          returnTo: null,
          skipped: false,
        },
        {
          position: 5,
          ownName: null,
          type: "core/approve",
          moduleId: "core",
          name: "app.workflow.step.approve",
          page: null,
          performer: {
            kind: "assigned",
            team: makers,
            userId: null,
            active: true,
          },
          returnTo: 2,
          skipped: false,
        },
      ]);
      expect(
        (await workflowOf(inNews.itemId)).steps[2]?.performer?.userId,
      ).toBe(idOf("Ben"));
    });

    it("says what each person may do, as the changes allow it", async () => {
      const taken = await itemWith(byTeam());
      expect(await seenBy("Ann", taken)).toEqual(["not_taken", "claim"]);
      expect(await seenBy("Owner", taken)).toEqual(["not_taken", ""]);
      await made(claim("Ann", taken));
      expect(await seenBy("Ann", taken)).toEqual([null, outcomes]);
      expect(await seenBy("Ben", taken)).toEqual([null, ""]);

      const chosen = await itemOf(await typeWith(byManager()), {}, studioRoom);
      for (const who of ["Owner", "Admin", "Chief"]) {
        expect(await seenBy(who, chosen)).toEqual(["not_chosen", "assign"]);
      }
      expect(await seenBy("Ann", chosen)).toEqual(["not_chosen", ""]);
      const { step } = await workflowOf(chosen.itemId, "Chief");
      expect([...(step?.actions.assign ?? [])].sort()).toEqual(
        [idOf("Ann"), idOf("Ben")].sort(),
      );
      await made(assign("Chief", chosen, "Ann"));
      expect(await seenBy("Chief", chosen)).toEqual([null, "assign"]);
      expect(await seenBy("Ann", chosen)).toEqual([null, outcomes]);

      const system = await itemWith({ type: "studio/copy" });
      expect(await seenBy("Owner", system)).toEqual([null, ""]);
    });

    it("says which outcomes of an approval need a note", async () => {
      const at = await itemWith(approval(1));
      await made(claim("Cat", at));
      const { step } = await workflowOf(at.itemId);
      expect(step?.actions.finish).toEqual([
        { outcome: "approve", needsNote: false },
        { outcome: "approve_with_changes", needsNote: true },
        { outcome: "return", needsNote: true },
        { outcome: "reject", needsNote: true },
      ]);
      const own = await itemWith(byAnyone);
      await made(claim("Cat", own));
      const { step: other } = await workflowOf(own.itemId);
      expect(other?.actions.finish.map(({ needsNote }) => needsNote)).toEqual([
        false,
        false,
        false,
      ]);
    });

    it("gives the reason a step waits: the trash first, then its module", async () => {
      const at = await itemWith(byPerson("Ann"));
      const free = await itemWith(byAnyone);
      expect(await seenBy("Ann", at)).toEqual([null, outcomes]);
      await turnStudio(false);
      try {
        expect(await seenBy("Ann", at)).toEqual(["module_off", "release"]);
        const { steps } = await workflowOf(free.itemId);
        expect(steps[1]).toMatchObject({
          type: "studio/edit",
          name: null,
          page: null,
        });
        await done("Owner", "POST", `/api/items/${at.itemId}/trash`);
        expect(await seenBy("Ann", at)).toEqual(["trashed", ""]);
      } finally {
        await turnStudio(true);
      }
      expect(await seenBy("Ann", at)).toEqual(["trashed", ""]);
      await done("Owner", "POST", `/api/items/${at.itemId}/restore`);
      await made(release("Ann", at));
      expect(await seenBy("Ann", at)).toEqual(["not_taken", "claim"]);
      expect(await seenBy("Ben", at)).toEqual(["not_taken", ""]);
    });

    it("says when who does it no longer can, holding it or not", async () => {
      await invite("Mover", "member");
      const crew = await newTeam("Movers", "Mover", "Ben");
      const held = await itemWith(byManager(crew));
      await made(assign("Owner", held, "Mover"));
      await done(
        "Owner",
        "DELETE",
        `/api/teams/${crew}/members/${ids["Mover"]}`,
      );
      expect(await seenBy("Mover", held)).toEqual(["person_gone", ""]);
      expect(await seenBy("Owner", held)).toEqual(["person_gone", "assign"]);

      const theirs = await itemWith(byAnyone, byPerson("Mover"));
      await done("Owner", "DELETE", `${BASE}/members/${ids["Mover"]}`);
      await made(claim("Cat", theirs));
      await made(finish("Cat", theirs));
      expect(await seenBy("Cat", theirs)).toEqual(["person_gone", ""]);
      expect((await workflowOf(theirs.itemId)).steps[2]?.performer).toEqual({
        kind: "person",
        team: null,
        userId: ids["Mover"],
        active: false,
      });

      // Nobody is left to choose.
      await done("Owner", "PATCH", `/api/teams/${crew}`, { archived: true });
      const { step, steps } = await workflowOf(held.itemId, "Owner");
      expect(step?.actions.assign).toEqual([]);
      expect(steps[1]?.performer?.team).toEqual({
        name: "Movers",
        archived: true,
      });
    });

    it("says who ended the workflow, and what they wrote", async () => {
      const typeId = await typeWith(byAnyone, approval(2));
      const reject = await itemOf(typeId);
      const twice = await itemOf(typeId);
      for (const { itemId } of [reject, twice]) {
        const now = async () => ({
          itemId,
          stepId: (await workflowOf(itemId)).step?.id as string,
        });
        await made(claim("Cat", await now()));
        await made(finish("Cat", await now()));
        await made(claim("Ben", await now()));
        await made(
          itemId === reject.itemId
            ? finish("Ben", await now(), "reject", "Not ours")
            : finish("Ben", await now(), "approve_with_changes", "A new title"),
        );
      }
      const ended = await workflowOf(reject.itemId);
      expect(ended).toMatchObject({
        state: "rejected",
        position: 3,
        step: null,
        end: { userId: idOf("Ben"), note: "Not ours", at: expect.any(String) },
      });
      expect(ended.steps).toHaveLength(3);

      // The approval passes by itself after the edit, which ends it.
      const { step } = await workflowOf(twice.itemId);
      await made(
        finish("Cat", { itemId: twice.itemId, stepId: step?.id as string }),
      );
      expect(await workflowOf(twice.itemId)).toMatchObject({
        state: "done",
        position: 3,
        end: { userId: idOf("Cat"), note: null },
      });
      expect((await movesOf(twice.itemId)).entries[0]).toMatchObject({
        position: 3,
        action: "passed",
        actorId: null,
      });

      // One of "create" alone ends as the item is created.
      const alone = await itemWith();
      expect(await workflowOf(alone.itemId)).toMatchObject({
        state: "done",
        position: 1,
        end: { userId: idOf("Owner"), note: null },
      });
      expect(await movesOf(alone.itemId)).toEqual({
        entries: [],
        nextCursor: null,
      });
    });

    it("is the history with its notes, newest first, a page at a time", async () => {
      const at = await itemWith(byManager(), byTeam());
      await made(assign("Owner", at, "Ann"));
      await made(finish("Ann", at, "cut_short", "The tape ended"));
      const { step } = await workflowOf(at.itemId);
      const next = { itemId: at.itemId, stepId: step?.id as string };
      const first = await movesOf(at.itemId);
      const move = { id: expect.any(String), at: expect.any(String) };
      expect(first).toEqual({
        entries: [
          {
            ...move,
            position: 2,
            action: "finished",
            actorId: idOf("Ann"),
            userId: null,
            fromUserId: null,
            to: null,
            system: false,
            outcome: "cut_short",
            note: "The tape ended",
          },
          {
            ...move,
            position: 2,
            action: "assigned",
            actorId: idOf("Owner"),
            userId: idOf("Ann"),
            fromUserId: null,
            to: null,
            system: false,
            outcome: null,
            note: null,
          },
        ],
        nextCursor: null,
      });

      for (let round = 0; round < 25; round += 1) {
        await made(claim("Ben", next));
        await made(release("Ben", next));
      }
      const newest = await movesOf(at.itemId);
      expect(newest.entries).toHaveLength(50);
      expect(newest.entries[0]?.action).toBe("released");
      expect(newest.nextCursor).toBe(newest.entries[49]?.id);
      expect(await movesOf(at.itemId, newest.nextCursor ?? "")).toEqual(first);

      // A move of another item is no place to go on from.
      const other = await itemWith(byAnyone);
      await made(claim("Cat", other));
      const [foreign] = (await movesOf(other.itemId)).entries;
      expect((await movesOf(at.itemId, foreign?.id)).entries).toEqual([]);
    });

    it("is refused to who cannot open the item, and to another organization", async () => {
      const at = await itemWith(byAnyone);
      const paths = ["", "/history"].map(
        (path) => `/api/items/${at.itemId}/workflow${path}`,
      );
      for (const path of paths) {
        expect((await call("Nobody", "GET", path)).statusCode).toBe(401);
        await refused("noItem", () => call("Outsider", "GET", path));
      }
      const ctx = createModuleContext({
        services: { db: db(), cache },
        registry: app.modules,
        moduleId: "core",
        orgId: orgA,
        user: { id: idOf("Cat"), role: "member" },
        log: quietLog,
      });
      const runs = workflowRunsOf(
        { ...ctx, can: async () => false },
        async () => [],
      );
      for (const read of [runs.get, runs.history]) {
        await expect(read(at.itemId)).rejects.toMatchObject({
          code: "error.permission.denied",
        });
      }
    });

    it("has no history for an item without a workflow", async () => {
      const { id } = await done("Owner", "POST", "/api/items", {
        title: "Plain",
      });
      expect(await movesOf(id)).toEqual({ entries: [], nextCursor: null });
    });
  });

  describe("a manager's exceptions", () => {
    const WHY = "Because";
    const stepNow = async (itemId: string): Promise<At> => ({
      itemId,
      stepId: (await workflowOf(itemId)).step?.id as string,
    });
    /** Takes and finishes the step the item is at. */
    const through = async (who: string, itemId: string, outcome?: string) => {
      const at = await stepNow(itemId);
      const { step } = await workflowOf(itemId);
      if (!step?.holder) await made(claim(who, at));
      const note = outcome && outcome !== "approve" ? "A note" : undefined;
      await made(finish(who, at, outcome, note));
    };
    const skippedIn = async (itemId: string) =>
      (await workflowOf(itemId)).steps
        .filter(({ skipped }) => skipped)
        .map(({ position }) => position);
    /** The kinds `who` is offered, and that they name the item's step. */
    const offered = async (who: string, at: At) => {
      const { exceptions } = await workflowOf(at.itemId, who);
      if (exceptions) expect(exceptions.stepId).toBe(at.stepId);
      return exceptions?.kinds ?? null;
    };
    const lastMove = async (itemId: string) => {
      const { entries } = (await done(
        "Cat",
        "GET",
        `/api/items/${itemId}/workflow/history`,
      )) as WorkflowMovePage;
      return entries[0];
    };

    beforeAll(async () => {
      // Boss manages Radio, and nothing else.
      await invite("Boss", "member");
      const radio = await done("Owner", "POST", `${BASE}/workspaces`, {
        name: "Radio",
      });
      const { roles } = await done("Owner", "GET", `${BASE}/workspace-roles`);
      await done(
        "Owner",
        "POST",
        `${BASE}/workspaces/${radio.number}/members`,
        {
          userId: ids["Boss"],
          roleId: (roles as { id: string; key: string }[]).find(
            ({ key }) => key === "manager",
          )?.id,
        },
      );
    });

    it("are for the managers of the item's home workspace", async () => {
      const typeId = await typeWith(byTeam(), approval(1), byAnyone);
      const inStudio = () => itemOf(typeId, {}, studioRoom);
      /** An item in Studio at its approval, which Ann holds. */
      const atApproval = async () => {
        const { itemId } = await inStudio();
        await through("Ann", itemId);
        const at = await stepNow(itemId);
        await made(claim("Ann", at));
        return at;
      };
      const kinds: [string, Step, string][] = [
        ["give", { userId: idOf("Ben") }, "running"],
        ["skip", {}, "running"],
        ["back", { to: 1 }, "running"],
        ["cancel", {}, "cancelled"],
        ["lift", { to: 2 }, "running"],
      ];
      for (const [kind, fields, state] of kinds) {
        const at = await atApproval();
        const lifts = kind === "lift";
        if (lifts) await made(finish("Ann", at, "reject", "Not ours"));
        // Who holds it, a member, and who manages another workspace.
        for (const who of ["Ann", "Cat", "Boss"]) {
          expect(await offered(who, at)).toBeNull();
          await refused("notManager", () => except(who, at, kind, fields));
        }
        for (const who of ["Chief", "Admin", "Owner"]) {
          expect(await offered(who, at)).toEqual(
            lifts ? ["lift"] : ["give", "back", "skip", "cancel"],
          );
        }
        const run = await made(except("Chief", at, kind, fields));
        expect([kind, run.state]).toEqual([kind, state]);
        // Sent twice, or late, it changes nothing.
        if (kind === "give") {
          const before = await everything();
          await made(except("Chief", at, kind, fields));
          expect(await everything()).toEqual(before);
        } else {
          await refused(
            lifts
              ? "notRejected"
              : kind === "cancel"
                ? "notRunning"
                : "finished",
            () => except("Chief", at, kind, fields),
          );
        }
      }
    });

    it("need a reason", async () => {
      const typeId = await typeWith(byAnyone, approval(1));
      const at = await itemOf(typeId);
      const rejected = await itemOf(typeId);
      await through("Cat", rejected.itemId);
      const last = await stepNow(rejected.itemId);
      await through("Cat", rejected.itemId, "reject");
      const kinds: [At, string, Step][] = [
        [at, "give", { userId: idOf("Cat") }],
        [at, "skip", {}],
        [at, "back", { to: 1 }],
        [at, "cancel", {}],
        [last, "lift", { to: 1 }],
      ];
      for (const [on, kind, fields] of kinds) {
        for (const reason of [
          undefined,
          "",
          "  \n",
          "x".repeat(WORKFLOW_NOTE_MAX + 1),
          "a\u0000b",
        ]) {
          await refused("invalid", () =>
            except("Owner", on, kind, { ...fields, reason }),
          );
        }
      }
      for (const [kind, fields] of [
        ["give", {}],
        ["back", {}],
        ["back", { to: 0 }],
        ["skip", { to: 1 }],
        ["other", {}],
      ] as const) {
        await refused("invalid", () => except("Owner", at, kind, fields));
      }
    });

    it("are refused for an item in the trash, and offered to nobody", async () => {
      const at = await itemWith(approval(1));
      await made(claim("Cat", at));
      await made(finish("Cat", at, "reject", "No"));
      await done("Owner", "POST", `/api/items/${at.itemId}/trash`);
      expect(await offered("Owner", at)).toBeNull();
      await refused("trashed", () => except("Owner", at, "lift", { to: 1 }));
    });

    it("need a session, and come from the app", async () => {
      const at = await itemWith(byAnyone);
      expect((await except("Nobody", at, "skip")).statusCode).toBe(401);
      const foreign = await app.inject({
        method: "POST",
        url: url(at, "exception"),
        headers: {
          origin: "https://elsewhere.example",
          cookie: cookies["Owner"] ?? "",
        },
        payload: { kind: "skip", reason: WHY },
      });
      expect(foreign.json().code).toBe("error.request.origin_untrusted");
    });

    describe("giving a step", () => {
      it("works for every way of choosing the person, held or not", async () => {
        for (const step of [
          byAnyone,
          byTeam(),
          byManager(),
          byPerson("Ann"),
          approval(1, { kind: "team", teamId: team }),
        ]) {
          const at = await itemWith(step);
          const before = (await workflowOf(at.itemId)).step?.holder?.userId;
          const run = await made(give("Owner", at, "Cat"));
          expect(run.step).toMatchObject({
            id: at.stepId,
            holder: holder("Cat"),
          });
          expect((await historyOf(at.itemId)).at(-1)).toEqual([
            2,
            "reassigned",
            idOf("Owner"),
            {
              userId: idOf("Cat"),
              ...(before ? { from: before } : {}),
              note: WHY,
            },
          ]);
          // Whoever had it can do nothing more.
          await refused("notHolder", () => finish("Ann", at));
        }
      });

      it("lets someone outside the step's team finish it", async () => {
        const at = await itemWith(byTeam(), byAnyone);
        await made(claim("Ann", at));
        await made(give("Owner", at, "Cat"));
        const { step } = await workflowOf(at.itemId, "Cat");
        expect(step).toMatchObject({
          waits: null,
          actions: { claim: false, release: true },
        });
        expect(step?.actions.finish).toHaveLength(3);
        const after = await made(finish("Cat", at));
        expect(after.step?.position).toBe(3);

        // Only this once: back at the step, it waits for its team.
        await made(
          except("Owner", await stepNow(at.itemId), "back", { to: 2 }),
        );
        const again = await stepNow(at.itemId);
        expect((await workflowOf(at.itemId)).step?.holder).toBeNull();
        await refused("claimNotAllowed", () => claim("Cat", again));
      });

      it("ends when they give the step back, or another is named", async () => {
        const at = await itemWith(byTeam());
        await made(give("Owner", at, "Cat"));
        await made(release("Cat", at));
        expect((await workflowOf(at.itemId, "Cat")).step?.waits).toBe(
          "not_taken",
        );
        await refused("claimNotAllowed", () => claim("Cat", at));
        await made(claim("Ann", at));

        const chosen = await itemWith(byManager());
        await made(give("Owner", chosen, "Cat"));
        await made(assign("Owner", chosen, "Ann"));
        const crew = await rowsOf(
          sql`select by_exception from core.workflow_run_steps
               where id = ${chosen.stepId}`,
        );
        expect(crew).toEqual([{ by_exception: false }]);
      });

      it("takes it from someone who left the step's team, or the organization", async () => {
        await invite("Quitter", "member");
        const crew = await newTeam("Quitters", "Quitter", "Ben");
        const [left, gone, back] = [
          await itemWith(byTeam(crew)),
          await itemWith(byTeam(crew)),
          await itemWith(byTeam(crew)),
        ];
        for (const at of [left, gone, back]) await made(claim("Quitter", at));
        await done(
          "Owner",
          "DELETE",
          `/api/teams/${crew}/members/${ids["Quitter"]}`,
        );
        expect((await workflowOf(left.itemId)).step?.waits).toBe("person_gone");
        await made(give("Owner", left, "Ben"));
        await made(finish("Ben", left));

        // It can also be theirs again, without the team.
        const run = await made(give("Owner", back, "Quitter"));
        expect(run.step?.holder).toEqual(holder("Quitter"));

        await done("Owner", "DELETE", `${BASE}/members/${ids["Quitter"]}`);
        expect((await workflowOf(back.itemId)).step?.holder).toEqual(
          holder("Quitter", false),
        );
        await made(give("Owner", gone, "Cat"));
        await made(finish("Cat", gone));
        await refused("cannotOpen", () => give("Owner", back, "Quitter"));
      });

      it("is refused for who cannot open the item, and a step of the system", async () => {
        const at = await itemWith(byAnyone);
        for (const who of ["Outsider", crypto.randomUUID()]) {
          await refused("cannotOpen", () => give("Owner", at, who));
        }
        const system = await itemWith({ type: "studio/copy" });
        expect(await offered("Owner", system)).toEqual([
          "back",
          "skip",
          "cancel",
        ]);
        await refused("noPerson", () => give("Owner", system, "Cat"));
      });
    });

    describe("skipping a step", () => {
      it("lets the next one wait, and shows the step as skipped", async () => {
        const at = await itemWith(byAnyone, byPerson("Ann"), byAnyone);
        await made(claim("Cat", at));
        const run = await made(except("Owner", at, "skip"));
        expect(run.step).toMatchObject({ position: 3, holder: holder("Ann") });
        expect(await skippedIn(at.itemId)).toEqual([2]);
        expect((await historyOf(at.itemId)).slice(1)).toEqual([
          [2, "skipped", idOf("Owner"), { to: 3, note: WHY }],
          [3, "assigned", null, { userId: idOf("Ann") }],
        ]);
        // Done later, it is not skipped any more.
        await made(
          except("Owner", await stepNow(at.itemId), "back", { to: 2 }),
        );
        await through("Cat", at.itemId);
        expect(await skippedIn(at.itemId)).toEqual([]);
      });

      it("ends the workflow at the last one", async () => {
        const at = await itemWith(byAnyone);
        const run = await made(except("Owner", at, "skip"));
        expect(run).toMatchObject({ state: "done", step: null });
        expect(await workflowOf(at.itemId, "Owner")).toMatchObject({
          position: 2,
          exceptions: null,
          end: { userId: idOf("Owner"), note: WHY },
        });
        expect(await skippedIn(at.itemId)).toEqual([2]);
        expect(await lastMove(at.itemId)).toMatchObject({
          position: 2,
          action: "skipped",
          to: null,
          note: WHY,
        });
      });

      it("goes past an approval that passes by itself, which is not skipped", async () => {
        const at = await itemWith(byAnyone, approval(2), byAnyone);
        await through("Cat", at.itemId);
        await through("Ben", at.itemId, "approve_with_changes");
        const run = await made(
          except("Owner", await stepNow(at.itemId), "skip"),
        );
        expect(run.step?.position).toBe(4);
        expect(await skippedIn(at.itemId)).toEqual([2]);
        expect((await historyOf(at.itemId)).slice(-2)).toEqual([
          [2, "skipped", idOf("Owner"), { to: 4, note: WHY }],
          [3, "passed", null, {}],
        ]);
      });

      it("works while the step's module is off", async () => {
        const at = await itemWith(byAnyone, approval(1));
        const turn = (enabled: boolean) =>
          setModuleEnabled(
            { db: db(), cache },
            app.modules,
            orgA,
            "studio",
            enabled,
          );
        await turn(false);
        try {
          expect((await made(except("Owner", at, "skip"))).step?.type).toBe(
            "core/approve",
          );
        } finally {
          await turn(true);
        }
      });
    });

    describe("moving the item back", () => {
      it("lets that step and the ones after it be done again", async () => {
        const at = await itemWith(byAnyone, byAnyone, byAnyone);
        await through("Cat", at.itemId);
        await through("Ben", at.itemId);
        const last = await stepNow(at.itemId);
        for (const to of [4, 5]) {
          await refused("moveNotAllowed", () =>
            except("Owner", last, "back", { to }),
          );
        }
        const run = await made(except("Owner", last, "back", { to: 2 }));
        // Whoever did it last does it again.
        expect(run.step).toMatchObject({ position: 2, holder: holder("Cat") });
        expect((await historyOf(at.itemId)).slice(-2)).toEqual([
          [4, "moved_back", idOf("Owner"), { to: 2, note: WHY }],
          [2, "assigned", null, { userId: idOf("Cat") }],
        ]);
        expect(await skippedIn(at.itemId)).toEqual([]);
        await through("Cat", at.itemId);
        await through("Ben", at.itemId);
        await through("Cat", at.itemId);
        expect((await workflowOf(at.itemId)).state).toBe("done");
      });

      it("asks for an approval it is moved to, also one that would pass", async () => {
        const at = await itemWith(byAnyone, approval(2), approval(2));
        await through("Cat", at.itemId);
        await through("Ben", at.itemId, "approve");
        await through("Ben", at.itemId, "approve_with_changes");
        await through("Cat", at.itemId);
        const third = await stepNow(at.itemId);
        expect((await workflowOf(at.itemId)).step?.position).toBe(3);
        await made(finish("Ben", third, "reject", "No"));
        // The approval after it was given with changes, and is asked again.
        const run = await made(except("Owner", third, "lift", { to: 4 }));
        expect(run.step?.position).toBe(4);
      });
    });

    describe("lifting a rejection", () => {
      it("puts the item at the first, a middle or the last step", async () => {
        const typeId = await typeWith(
          byAnyone,
          approval(2),
          byAnyone,
          byPerson("Ann"),
        );
        const cases: [number, string | null, number[]][] = [
          [1, "Owner", []],
          [2, "Cat", []],
          [3, "Ben", []],
          [4, null, [3]],
          [5, "Ann", [3, 4]],
        ];
        for (const [to, given, skipped] of cases) {
          const { itemId } = await itemOf(typeId);
          await through("Cat", itemId);
          const at = await stepNow(itemId);
          await through("Ben", itemId, "reject");
          const run = await made(except("Owner", at, "lift", { to }));
          expect(run).toMatchObject({
            state: "running",
            step: { position: to, holder: given ? holder(given) : null },
          });
          const view = await workflowOf(itemId);
          expect([view.position, view.end]).toEqual([to, null]);
          expect(await skippedIn(itemId)).toEqual(skipped);
          expect(
            (await historyOf(itemId)).find(([, action]) => action === "lifted"),
          ).toEqual([3, "lifted", idOf("Owner"), { to, note: WHY }]);
          await through(
            given ?? "Cat",
            itemId,
            to === 1 ? "created" : to === 3 ? "approve" : undefined,
          );
          const after = await workflowOf(itemId);
          expect([after.state, after.position]).toEqual(
            to === 5 ? ["done", 5] : ["running", to + 1],
          );
        }
      });

      it("is only of a rejected workflow, to a step it has", async () => {
        const at = await itemWith(byAnyone, approval(2));
        await refused("notRejected", () =>
          except("Owner", at, "lift", { to: 1 }),
        );
        await through("Cat", at.itemId);
        const last = await stepNow(at.itemId);
        await through("Ben", at.itemId, "reject");
        await refused("notRejected", () =>
          except("Owner", at, "lift", { to: 1 }),
        );
        await refused("moveNotAllowed", () =>
          except("Owner", last, "lift", { to: 4 }),
        );
        for (const kind of ["skip", "cancel"]) {
          await refused("notRunning", () => except("Owner", last, kind));
        }
      });
    });

    describe("cancelling the workflow", () => {
      it("ends it and keeps the item", async () => {
        const at = await itemWith(byAnyone, byAnyone);
        await made(claim("Cat", at));
        const run = await made(except("Owner", at, "cancel"));
        expect(run).toMatchObject({ state: "cancelled", step: null });
        expect(await workflowOf(at.itemId, "Owner")).toMatchObject({
          state: "cancelled",
          position: 2,
          exceptions: null,
          end: { userId: idOf("Owner"), note: WHY },
        });
        expect((await historyOf(at.itemId)).at(-1)).toEqual([
          2,
          "cancelled",
          idOf("Owner"),
          { note: WHY },
        ]);
        expect(
          await done("Cat", "GET", `/api/items/${at.itemId}`),
        ).toMatchObject({ id: at.itemId, trashedAt: null });
        await refused("notRunning", () => finish("Cat", at));
        await refused("notRunning", () =>
          except("Owner", at, "lift", { to: 1 }),
        );
      });
    });

    it("happen once when two are made at the same moment", async () => {
      const at = await itemWith(byAnyone, byAnyone, byAnyone);
      await made(claim("Cat", at));
      const answers = await Promise.all([
        except("Owner", at, "skip"),
        except("Admin", at, "skip"),
        finish("Cat", at),
      ]);
      expect(
        answers.filter(({ statusCode }) => statusCode === 200),
      ).toHaveLength(1);
      expect((await workflowOf(at.itemId)).position).toBe(3);
    });
  });

  describe("a person who left", () => {
    it("the step's team keeps nothing, and the step stays for a manager", async () => {
      const crew = await newTeam("Crew", "Ann", "Ben");
      const taken = await itemWith(byTeam(crew));
      const given = await itemWith(byManager(crew));
      await made(claim("Ann", taken));
      await made(assign("Owner", given, "Ann"));
      await done("Owner", "DELETE", `/api/teams/${crew}/members/${ids["Ann"]}`);
      for (const at of [taken, given]) {
        expect((await workflowOf(at.itemId)).step?.holder).toEqual(
          holder("Ann", false),
        );
        await refused("notHolder", () => finish("Ann", at));
        await refused("notHolder", () => release("Ann", at));
      }
      await refused("taken", () => claim("Ben", taken));
      const run = await made(assign("Owner", given, "Ben"));
      expect(run.step?.holder).toEqual(holder("Ben"));
      await made(finish("Ben", given));
    });

    it("the organization keeps nothing, and is given nothing", async () => {
      await invite("Leaver", "member");
      const typeId = await typeWith(byAnyone, byPerson("Leaver"));
      const taken = await itemOf(typeId);
      const later = await itemOf(typeId);
      await made(claim("Leaver", taken));
      await done("Owner", "DELETE", `${BASE}/members/${ids["Leaver"]}`);
      expect((await workflowOf(taken.itemId)).step?.holder).toEqual(
        holder("Leaver", false),
      );
      const before = await everything();
      expect((await finish("Leaver", taken)).statusCode).toBeGreaterThan(400);
      expect(await everything()).toEqual(before);

      // Their own step comes, and waits with nobody.
      await made(claim("Cat", later));
      const { step } = await made(finish("Cat", later));
      expect(step).toMatchObject({ position: 3, holder: null });
      const next = { itemId: later.itemId, stepId: step?.id as string };
      await refused("claimNotAllowed", () => claim("Cat", next));
    });

    it("while their claim is under way does not get the step", async () => {
      await invite("Late", "member");
      const steps = [
        await itemWith(byAnyone),
        await itemWith(byPerson("Late")),
      ];
      await made(release("Late", steps[1] as At));
      // What the request read of the person before they were removed.
      const ctx = createModuleContext({
        services: { db: db(), cache },
        registry: app.modules,
        moduleId: "core",
        orgId: orgA,
        user: { id: idOf("Late"), role: "member" },
        log: quietLog,
      });
      await done("Owner", "DELETE", `${BASE}/members/${ids["Late"]}`);
      for (const at of steps) {
        await expect(
          workflowRunsOf(ctx, async () => []).claim(at.itemId, at.stepId),
        ).rejects.toMatchObject({ code: refusals.claimNotAllowed[1] });
        expect((await workflowOf(at.itemId)).step?.holder).toBeNull();
      }
    });

    it("with their account leaves a step that nobody can take", async () => {
      await invite("Gone", "member");
      const at = await itemWith(byAnyone);
      await made(claim("Gone", at));
      await db().execute(
        sql`delete from auth."user" where id = ${ids["Gone"]}`,
      );
      expect((await workflowOf(at.itemId)).step?.holder).toEqual({
        userId: null,
        active: false,
      });
      await refused("taken", () => claim("Cat", at));
    });
  });

  describe("another organization", () => {
    it("sees and changes nothing", async () => {
      const at = await itemWith(byAnyone);
      await refused("noItem", () =>
        call("Outsider", "GET", `/api/items/${at.itemId}/workflow`),
      );
      for (const move of [
        () => claim("Outsider", at),
        () => release("Outsider", at),
        () => assign("Outsider", at, "Outsider"),
        () => finish("Outsider", at),
        () => give("Outsider", at, "Outsider"),
        () => except("Outsider", at, "skip"),
        () => except("Outsider", at, "back", { to: 1 }),
        () => except("Outsider", at, "lift", { to: 1 }),
        () => except("Outsider", at, "cancel"),
      ]) {
        await refused("noItem", move);
      }
    });

    it("finds no row in the tables, and writes none", async () => {
      const at = await itemWith(byPerson("Ann"));
      const before = await everything();
      const [found] = await rowsOf(
        sql`select id from core.workflow_runs where item_id = ${at.itemId}`,
      );
      for (const actor of [
        { userId: idOf("Outsider") },
        "whole-organization",
      ] as const) {
        for (const statement of [
          sql`select 1 from core.workflow_history`,
          sql`update core.workflow_runs set state = 'done', ended_at = now()`,
          sql`update core.workflow_run_steps set state = 'waiting', assignee_id = null`,
        ]) {
          expect(await run(orgB, actor, statement)).toBe(0);
        }
        expect(
          await run(
            orgB,
            actor,
            sql`insert into core.workflow_history
                  (org_id, run_id, item_id, position, action)
                values (${orgA}, ${found?.id}, ${at.itemId}, 2, 'claimed')`,
          ),
        ).toBe("42501");
      }
      expect(await everything()).toEqual(before);
    });
  });

  describe("the tables", () => {
    let at: At;
    let ended: At;
    beforeAll(async () => {
      const typeId = await typeWith(byPerson("Ann"));
      at = await itemOf(typeId);
      ended = await itemOf(typeId);
      await made(finish("Ann", ended));
    });
    const actors = () =>
      [{ userId: idOf("Owner") }, "whole-organization"] as const;

    it("change nothing of a run or a step but where it is, for anyone", async () => {
      const before = await everything();
      for (const actor of actors()) {
        for (const statement of [
          sql`update core.workflow_runs set version = 2 where item_id = ${at.itemId}`,
          sql`update core.workflow_runs set started_at = now() where item_id = ${at.itemId}`,
          sql`update core.workflow_run_steps set position = 1 where id = ${at.stepId}`,
          sql`update core.workflow_run_steps set entered_at = now() where id = ${at.stepId}`,
        ]) {
          expect(await run(orgA, actor, statement)).toBe("23514");
        }
        // Into what a step cannot be, or into another organization.
        for (const statement of [
          sql`update core.workflow_run_steps set state = 'waiting', finished_at = now() where id = ${at.stepId}`,
          sql`update core.workflow_runs set org_id = ${orgB} where item_id = ${at.itemId}`,
        ]) {
          expect(["42501", "23514"]).toContain(
            await run(orgA, actor, statement),
          );
        }
      }
      expect(await everything()).toEqual(before);
    });

    it("change nothing of what has ended, and nothing of the history", async () => {
      const before = await everything();
      for (const actor of actors()) {
        for (const statement of [
          sql`update core.workflow_runs set position = 1 where item_id = ${ended.itemId}`,
          sql`update core.workflow_runs set state = 'running', ended_at = null where item_id = ${ended.itemId}`,
          sql`update core.workflow_run_steps set outcome = 'copied' where item_id = ${ended.itemId}`,
          sql`update core.workflow_history set actor_id = null`,
          sql`delete from core.workflow_history`,
          sql`delete from core.workflow_run_steps`,
          sql`delete from core.workflow_runs`,
        ]) {
          expect(await run(orgA, actor, statement)).toBe(0);
        }
      }
      expect(await everything()).toEqual(before);
    });

    it("let a rejected workflow only run again, and a cancelled one nothing", async () => {
      const typeId = await typeWith(approval(1));
      const rejected = await itemOf(typeId);
      const cancelled = await itemOf(typeId);
      await made(claim("Cat", rejected));
      await made(finish("Cat", rejected, "reject", "No"));
      await made(except("Owner", cancelled, "cancel"));
      const before = await everything();
      for (const actor of actors()) {
        for (const statement of [
          sql`update core.workflow_runs set state = 'done' where item_id = ${rejected.itemId}`,
          sql`update core.workflow_runs set state = 'cancelled' where item_id = ${rejected.itemId}`,
          sql`update core.workflow_runs set position = 1 where item_id = ${rejected.itemId}`,
          sql`update core.workflow_runs set state = 'running', ended_at = null, version = 2 where item_id = ${rejected.itemId}`,
        ]) {
          expect(await run(orgA, actor, statement)).toBe("23514");
        }
        for (const statement of [
          sql`update core.workflow_runs set state = 'running', ended_at = null where item_id = ${cancelled.itemId}`,
          sql`update core.workflow_run_steps set by_exception = false where item_id in (${rejected.itemId}, ${cancelled.itemId})`,
        ]) {
          expect(await run(orgA, actor, statement)).toBe(0);
        }
      }
      expect(await everything()).toEqual(before);
    });

    it("lose the history with its item", async () => {
      expect(await historyOf(ended.itemId)).toHaveLength(2);
      await done("Owner", "POST", `/api/items/${ended.itemId}/trash`);
      await done("Owner", "DELETE", `/api/items/${ended.itemId}`);
      expect(await historyOf(ended.itemId)).toEqual([]);
    });
  });
});
