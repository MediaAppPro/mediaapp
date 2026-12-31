// A step's own name, and core's step for work done outside the app (#173;
// module contract, section 14): the name wherever the step is, as its version
// has it, and the new step in each way of choosing who does it. No module is
// installed here.
import {
  type Cache,
  type QueuedJob,
  NOTIFICATION_DELIVERY_JOB,
  deliverNotification,
  openSetup,
  syncMultiTenant,
  withOrgContext,
} from "@mediaapp/core/host";
import {
  ITEM_TITLE_MAX,
  type ItemWorkflow,
  WORKFLOW_NOTE_MAX,
  WORKFLOW_STEP_NAME_MAX,
  type Workflow,
  type WorkflowMovePage,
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

type Step = Record<string, unknown>;

const anyone = { kind: "anyone" };
const work = (performer: Step, fields: Step = {}): Step => ({
  type: "core/work",
  performer,
  ...fields,
});
const approval = (name?: string | null): Step => ({
  type: "core/approve",
  performer: anyone,
  returnTo: 1,
  ...(name === undefined ? {} : { name }),
});

describe("named steps and work outside the app", () => {
  let database: TestDatabase;
  let cache: Cache;
  let app: FastifyInstance;
  let orgA: string;
  let orgB: string;
  /** Ann and Ben. */
  let team: string;
  const cookies: Record<string, string> = {};
  const ids: Record<string, string> = {};

  const db = () => database.client.db;
  const idOf = (name: string) => ids[name] as string;

  const call = (
    who: string,
    method: "GET" | "POST" | "PUT",
    url: string,
    payload?: Record<string, unknown>,
  ) =>
    app.inject({
      method,
      url,
      headers: { origin: TEST_ORIGIN, cookie: cookies[who] ?? "" },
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
  /** A type whose workflow, "create" and `steps`, every new item of it has. */
  const typeWith = async (...steps: Step[]) => {
    types += 1;
    const { id: typeId } = await done("Owner", "POST", "/api/items/types", {
      name: `Type ${types}`,
    });
    const { id } = await done("Owner", "POST", "/api/workflows", {
      typeId,
      steps: [{ type: "core/create", performer: anyone }, ...steps],
    });
    await done("Owner", "PUT", `/api/workflows/${id}/active`, { active: true });
    await done(
      "Owner",
      "PUT",
      `${BASE}/workspaces/0/workflow-settings/${typeId}`,
      { mode: "required" },
    );
    return { typeId: typeId as string, workflowId: id as string };
  };
  const itemOf = async (typeId: string, title = "The item") =>
    (await done("Writer", "POST", "/api/items", { title, typeId }))
      .id as string;
  const itemWith = async (...steps: Step[]) =>
    itemOf((await typeWith(...steps)).typeId);

  const runOf = async (itemId: string, who = "Writer") =>
    (
      (await done(who, "GET", `/api/items/${itemId}/workflow`)) as {
        workflow: ItemWorkflow;
      }
    ).workflow;
  const namesOf = async (itemId: string) =>
    (await runOf(itemId)).steps.map(({ ownName }) => ownName);
  /** Makes a move at the step the item is at. */
  const move = async (
    who: string,
    itemId: string,
    kind: "claim" | "release" | "finish" | "exception",
    body?: Record<string, unknown>,
  ) => {
    const stepId = (await runOf(itemId)).step?.id as string;
    return done(
      who,
      "POST",
      `/api/items/${itemId}/workflow/steps/${stepId}/${kind}`,
      body,
    );
  };

  /** Delivers what waits: what `name` was told, oldest first. */
  const toldTo = async (name: string) => {
    const jobs = await withOrgContext(db(), orgA, async (tx) =>
      (
        await tx.execute<{ body: QueuedJob }>(
          sql`with gone as (
                delete from core.outbox where name = ${NOTIFICATION_DELIVERY_JOB}
                returning seq, body
              ) select body from gone order by seq`,
        )
      ).rows.map(({ body }) => body),
    );
    const told: { type: string; params: Record<string, unknown> }[] = [];
    for (const job of jobs) {
      await deliverNotification({ db: db(), cache }, app.modules, job);
      const { sourceId } = job.data as { sourceId: string };
      const { rows } = await withOrgContext(db(), orgA, async (tx) => {
        await tx.execute(
          sql`select set_config('app.user_id', ${idOf(name)}, true)`,
        );
        return tx.execute<{ type: string; params: Record<string, unknown> }>(
          sql`select type, params from core.notifications
               where source_id = ${sourceId}`,
        );
      });
      told.push(...rows);
    }
    return told;
  };

  /** The rows of core's view of steps for an item, as a job reads them. */
  const viewed = (itemId: string, orgId = orgA) =>
    withOrgContext(db(), orgId, async (tx) => {
      await tx.execute(sql`select set_config('app.whole_org', 'on', true)`);
      return (
        await tx.execute<{ step_type: string; step_name: string | null }>(
          sql`select step_type, step_name from core.workflow_steps_view
               where item_id = ${itemId}`,
        )
      ).rows;
    });

  beforeAll(async () => {
    database = await createTestDatabase();
    cache = await createTestCache();
    await syncMultiTenant(db(), true);
    app = buildTestApp(database.client, cache, { multiTenant: true }, {}, []);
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
    for (const name of ["Ann", "Ben", "Cat", "Writer"]) {
      await invite(name, "member");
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
    await done("Owner", "POST", "/api/session/organization", { orgId: orgB });
    await invite("Outsider", "owner");
    await done("Owner", "POST", "/api/session/organization", { orgId: orgA });
  }, 60_000);

  afterAll(async () => {
    await app?.close();
    cache?.disconnect();
    await database?.drop();
  });

  describe("a step's own name", () => {
    const FOUR = ["Facts", "Language", "القانون", "Final word"];

    it("tells four approvals apart in the definition, on the item and in the view", async () => {
      const { typeId, workflowId } = await typeWith(...FOUR.map(approval));
      const saved = (await done(
        "Owner",
        "GET",
        `/api/workflows/${workflowId}`,
      )) as Workflow;
      expect(saved.steps.map(({ name }) => name)).toEqual([null, ...FOUR]);

      const itemId = await itemOf(typeId);
      for (const name of FOUR) {
        expect(await viewed(itemId)).toEqual([
          { step_type: "core/approve", step_name: name },
        ]);
        await move("Cat", itemId, "claim");
        await move("Cat", itemId, "finish", { outcome: "approve" });
      }
      const run = await runOf(itemId);
      expect(run.state).toBe("done");
      expect(run.steps.map(({ ownName, name }) => [ownName, name])).toEqual([
        [null, "app.workflow.step.create"],
        ...FOUR.map((name) => [name, "app.workflow.step.approve"]),
      ]);
      // The history names a step by its place among these.
      const { entries } = (await done(
        "Cat",
        "GET",
        `/api/items/${itemId}/workflow/history`,
      )) as WorkflowMovePage;
      expect(
        entries
          .filter(({ outcome }) => outcome === "approve")
          .map(({ position }) => run.steps[position - 1]?.ownName),
      ).toEqual([...FOUR].reverse());
    });

    it("tells them apart in each notification about a step", async () => {
      await toldTo("Ann");
      const { typeId } = await typeWith(
        {
          ...approval("Facts"),
          performer: { kind: "person", userId: idOf("Ann"), exceptions: [] },
        },
        { ...approval("Language"), performer: { kind: "team", teamId: team } },
        {
          ...approval("Law"),
          performer: { kind: "assigned", teamId: team },
          returnTo: 2,
        },
        approval("Final word"),
      );
      const itemId = await itemOf(typeId);
      const item = "The item";
      expect(await toldTo("Ann")).toEqual([
        {
          type: "core.workflow_step_given",
          params: { item, step: 2, stepName: "Facts" },
        },
      ]);
      await move("Owner", itemId, "exception", {
        kind: "give",
        userId: idOf("Ben"),
        reason: "Away",
      });
      expect(await toldTo("Ann")).toEqual([
        {
          type: "core.workflow_step_taken",
          params: { item, step: 2, stepName: "Facts", note: "Away" },
        },
      ]);
      await move("Ben", itemId, "finish", { outcome: "approve" });
      expect(await toldTo("Ann")).toEqual([
        {
          type: "core.workflow_team_waiting",
          params: { item, step: 3, stepName: "Language" },
        },
      ]);
      await move("Ben", itemId, "claim");
      await move("Ben", itemId, "finish", { outcome: "approve" });
      expect(await toldTo("Owner")).toEqual([
        {
          type: "core.workflow_needs_manager",
          params: { item, step: 4, stepName: "Law" },
        },
      ]);
      await move("Owner", itemId, "exception", {
        kind: "skip",
        reason: "Not today",
      });
      await move("Cat", itemId, "claim");
      await toldTo("Ann");
      await move("Owner", itemId, "exception", {
        kind: "back",
        to: 3,
        reason: "One word",
      });
      await toldTo("Ann");
      // Back to Ben, who approves the language again; then to the facts.
      await move("Ben", itemId, "finish", {
        outcome: "return",
        note: "Who wrote this?",
      });
      expect(await toldTo("Writer")).toEqual([
        // Its first step has no name of its own.
        {
          type: "core.workflow_item_returned",
          params: { item, step: 1, note: "Who wrote this?" },
        },
      ]);
    });

    it("leaves room for the longest name, title and note, in any script", async () => {
      for (const letter of ["ن", "字", "\u{1F600}", '"']) {
        const fill = (length: number) => letter.repeat(length / letter.length);
        const name = fill(WORKFLOW_STEP_NAME_MAX);
        const { typeId } = await typeWith(work(anyone, { name }), {
          ...approval(),
          returnTo: 2,
        });
        const itemId = await itemOf(typeId, fill(ITEM_TITLE_MAX));
        await move("Ann", itemId, "claim");
        await move("Ann", itemId, "finish", { outcome: "done" });
        await move("Cat", itemId, "claim");
        await toldTo("Ann");
        await move("Cat", itemId, "finish", {
          outcome: "return",
          note: fill(WORKFLOW_NOTE_MAX),
        });
        const [told] = await toldTo("Ann");
        expect(told?.params["stepName"]).toBe(name);
        expect(told?.params["item"]).toBe(fill(ITEM_TITLE_MAX));
        expect((told?.params["note"] as string).length).toBeGreaterThan(
          WORKFLOW_NOTE_MAX / 5,
        );
      }
    });

    it("is null for a step without one, left out or left empty", async () => {
      const { typeId, workflowId } = await typeWith(
        approval(),
        approval(null),
        approval("   "),
        approval("  Facts "),
      );
      const saved = (await done(
        "Owner",
        "GET",
        `/api/workflows/${workflowId}`,
      )) as Workflow;
      const names = [null, null, null, null, "Facts"];
      expect(saved.steps.map(({ name }) => name)).toEqual(names);
      const itemId = await itemOf(typeId);
      expect(await namesOf(itemId)).toEqual(names);
      expect(await viewed(itemId)).toEqual([
        { step_type: "core/approve", step_name: null },
      ]);
    });

    it("is one line, with a limit", async () => {
      const { id: typeId } = await done("Owner", "POST", "/api/items/types", {
        name: "Refused",
      });
      for (const name of [
        "n".repeat(WORKFLOW_STEP_NAME_MAX + 1),
        "two\nlines",
        "two\u2028lines",
        "a\u0000b",
        "half \ud83d",
        7,
      ]) {
        const refused = await call("Owner", "POST", "/api/workflows", {
          typeId,
          steps: [
            { type: "core/create", performer: anyone },
            { ...approval(), name },
          ],
        });
        expect(refused.statusCode).toBe(400);
      }
    });

    it("stays as it was for a running workflow when the definition is renamed", async () => {
      const { typeId, workflowId } = await typeWith(
        approval("Facts"),
        approval("Language"),
      );
      const before = await itemOf(typeId);
      await done("Owner", "PUT", `/api/workflows/${workflowId}`, {
        steps: [
          { type: "core/create", performer: anyone },
          approval("Sources"),
          approval(),
        ],
      });
      const after = await itemOf(typeId);
      expect(await namesOf(before)).toEqual([null, "Facts", "Language"]);
      expect(await namesOf(after)).toEqual([null, "Sources", null]);
      expect((await viewed(before))[0]?.step_name).toBe("Facts");
      expect((await viewed(after))[0]?.step_name).toBe("Sources");
      await move("Cat", before, "claim");
      await move("Cat", before, "finish", { outcome: "approve" });
      expect((await viewed(before))[0]?.step_name).toBe("Language");
    });
  });

  describe("work outside the app", () => {
    it("is finished by whoever does it, chosen in each of the four ways", async () => {
      const ways: [Step, () => Promise<unknown>, string][] = [
        [anyone, () => Promise.resolve(), "Cat"],
        [{ kind: "team", teamId: team }, () => Promise.resolve(), "Ann"],
        [
          { kind: "assigned", teamId: team },
          async () => {
            const { itemId, stepId } = here;
            await done(
              "Owner",
              "PUT",
              `/api/items/${itemId}/workflow/steps/${stepId}/assignee`,
              { userId: idOf("Ben") },
            );
          },
          "Ben",
        ],
        [
          { kind: "person", userId: idOf("Ann"), exceptions: [] },
          () => Promise.resolve(),
          "Ann",
        ],
      ];
      let here = { itemId: "", stepId: "" };
      for (const [performer, choose, who] of ways) {
        const itemId = await itemWith(work(performer), approval());
        here = { itemId, stepId: (await runOf(itemId)).step?.id as string };
        await choose();
        if ((await runOf(itemId, who)).step?.actions.claim) {
          await move(who, itemId, "claim");
        }
        // One outcome, which asks for no note.
        expect((await runOf(itemId, who)).step?.actions.finish).toEqual([
          { outcome: "done", needsNote: false },
        ]);
        await move(who, itemId, "finish", {
          outcome: "done",
          ...(who === "Ann" ? { note: "Two tapes" } : {}),
        });
        expect((await runOf(itemId)).position).toBe(3);
        const { entries } = (await done(
          who,
          "GET",
          `/api/items/${itemId}/workflow/history`,
        )) as WorkflowMovePage;
        expect(
          entries.find(({ position, action }) => {
            return position === 2 && action === "finished";
          }),
        ).toMatchObject({
          actorId: idOf(who),
          outcome: "done",
          note: who === "Ann" ? "Two tapes" : null,
        });
      }
    });

    it("shows its instructions to who has it, or can take it, and nobody else", async () => {
      const instructions = "Two cameras.\nKeep the long takes.";
      const itemId = await itemWith(
        work(
          { kind: "team", teamId: team },
          { settings: { instructions: `  ${instructions} ` } },
        ),
        approval(),
      );
      const seen = async () =>
        Object.fromEntries(
          await Promise.all(
            ["Ann", "Ben", "Cat", "Owner"].map(async (who) => [
              who,
              (await runOf(itemId, who)).step?.instructions,
            ]),
          ),
        );
      const team2 = { Ann: instructions, Ben: instructions };
      expect(await seen()).toEqual({ ...team2, Cat: null, Owner: null });
      await move("Ann", itemId, "claim");
      expect(await seen()).toEqual({
        Ann: instructions,
        Ben: null,
        Cat: null,
        Owner: null,
      });
      await move("Ann", itemId, "finish", { outcome: "done" });
      expect(Object.values(await seen())).toEqual([null, null, null, null]);
    });

    it("needs no instructions, and takes nothing else", async () => {
      for (const settings of [undefined, {}, { instructions: "  " }]) {
        const itemId = await itemWith(
          work(anyone, settings === undefined ? {} : { settings }),
        );
        expect((await runOf(itemId, "Cat")).step?.instructions).toBeNull();
      }
      for (const settings of [
        { instructions: "i".repeat(2001) },
        { label: "Film" },
      ]) {
        types += 1;
        const { id: typeId } = await done("Owner", "POST", "/api/items/types", {
          name: `Type ${types}`,
        });
        const refused = await call("Owner", "POST", "/api/workflows", {
          typeId,
          steps: [
            { type: "core/create", performer: anyone },
            work(anyone, { settings }),
          ],
        });
        expect(refused.json()).toMatchObject({
          code: "error.workflow.incomplete",
          params: { problems: [{ step: 2, code: "settings_invalid" }] },
        });
      }
    });

    it("runs to the end with create and approve while no module is installed", async () => {
      expect(app.modules.modules).toHaveLength(0);
      const { stepTypes } = await done(
        "Owner",
        "GET",
        "/api/workflows/step-types",
      );
      expect(stepTypes.map(({ type }: { type: string }) => type)).toEqual([
        "core/create",
        "core/work",
        "core/approve",
      ]);
      const itemId = await itemWith(work(anyone, { name: "Film it" }), {
        ...approval(),
        returnTo: 2,
      });
      await move("Ann", itemId, "claim");
      await move("Ann", itemId, "finish", { outcome: "done" });
      await move("Cat", itemId, "claim");
      await move("Cat", itemId, "finish", {
        outcome: "return",
        note: "Too dark",
      });
      // Back with who did it.
      const back = await runOf(itemId, "Ann");
      expect(back).toMatchObject({
        position: 2,
        step: { type: "core/work", holder: { userId: idOf("Ann") } },
      });
      await move("Ann", itemId, "finish", { outcome: "done", note: "Again" });
      await move("Cat", itemId, "finish", { outcome: "approve" });
      expect(await runOf(itemId)).toMatchObject({ state: "done", step: null });
      expect(await viewed(itemId)).toEqual([]);
    });
  });

  it("shows another organization nothing of either", async () => {
    const { typeId, workflowId } = await typeWith(
      work(anyone, { name: "Secret", settings: { instructions: "Hush" } }),
    );
    const itemId = await itemOf(typeId);
    for (const url of [
      `/api/workflows/${workflowId}`,
      `/api/items/${itemId}/workflow`,
      `/api/items/${itemId}/workflow/history`,
    ]) {
      const response = await call("Outsider", "GET", url);
      expect(response.statusCode).toBe(404);
      expect(response.body).not.toMatch(/Secret|Hush/);
    }
    const stepId = (await runOf(itemId)).step?.id as string;
    for (const kind of ["claim", "finish"]) {
      const refused = await call(
        "Outsider",
        "POST",
        `/api/items/${itemId}/workflow/steps/${stepId}/${kind}`,
        kind === "finish" ? { outcome: "done" } : undefined,
      );
      expect(refused.statusCode).toBe(404);
    }
    expect(await viewed(itemId, orgB)).toEqual([]);
    expect(await viewed(itemId)).toHaveLength(1);
  });
});
