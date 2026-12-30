// Starting a workflow when an item is created (#173): which items start one,
// who the "create" step lets create them, what is written, and that a refusal
// or a rollback leaves nothing behind.
import {
  type Cache,
  type RuntimeLogger,
  createModuleContext,
  createModuleRegistry,
  defineModule,
  openSetup,
  syncMultiTenant,
  withOrgContext,
} from "@mediaapp/core/host";
import type { ItemInput, Items, WorkflowMode } from "@mediaapp/shared";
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
const BASE = "/api/organizations/current";

/** Creates items from its own transactions. Only tests install it. */
const boards = defineModule({ id: "boards" });

const quietLog: RuntimeLogger = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
  child: () => quietLog,
};

type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
type Actor = { userId: string } | "whole-organization";
type Performer = Record<string, unknown>;

const anyone: Performer = { kind: "anyone" };
const approve = { type: "core/approve", performer: anyone, returnTo: 1 };

interface RunRow {
  id: string;
  definition_id: string;
  version: number;
  state: string;
  position: number;
  ended: boolean;
}

interface StepRow {
  position: number;
  state: string;
  assignee_id: string | null;
  outcome: string | null;
  finished: boolean;
}

describe("starting a workflow when an item is created", () => {
  let database: TestDatabase;
  let cache: Cache;
  let app: FastifyInstance;
  let orgA: string;
  let orgB: string;
  let news: string;
  let sport: string;
  /** Has Maker. */
  let team: string;
  const cookies: Record<string, string> = {};
  const ids: Record<string, string> = {};
  let main: string;
  let studio: string;

  const db = () => database.client.db;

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

  /** What a statement returns in Alpha, read as core. */
  const rowsOf = async <T extends Record<string, unknown>>(
    statement: ReturnType<typeof sql>,
  ) =>
    (await inOrg(orgA, "whole-organization", (tx) => tx.execute<T>(statement)))
      .rows;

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
  const done = async (
    who: string,
    method: Method,
    url: string,
    payload?: Record<string, unknown>,
  ) => {
    const response = await call(who, method, url, payload);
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

  let types = 0;
  const newType = async (): Promise<string> => {
    types += 1;
    return (
      await done("Owner", "POST", "/api/items/types", { name: `Type ${types}` })
    ).id;
  };

  const turn = (id: string, active: boolean) =>
    done("Owner", "PUT", `/api/workflows/${id}/active`, { active });

  /** A definition of `typeId`, turned on; "create" is `performer`'s. */
  const define = async (
    typeId: string,
    {
      performer = anyone,
      programmeId,
      steps = [approve],
    }: {
      performer?: Performer;
      programmeId?: string;
      steps?: Record<string, unknown>[];
    } = {},
  ): Promise<string> => {
    const { id } = await done("Owner", "POST", "/api/workflows", {
      typeId,
      steps: [{ type: "core/create", performer }, ...steps],
      ...(programmeId ? { programmeId } : {}),
    });
    await turn(id, true);
    return id;
  };

  const set = (typeId: string, mode: WorkflowMode, number = 0) =>
    done(
      "Owner",
      "PUT",
      `${BASE}/workspaces/${number}/workflow-settings/${typeId}`,
      { mode },
    );

  /** A new type with a workflow in `mode`, and that workflow. */
  const typeWith = async (
    mode: WorkflowMode,
    options?: Parameters<typeof define>[1],
  ) => {
    const typeId = await newType();
    const definitionId = await define(typeId, options);
    if (mode !== "free") await set(typeId, mode);
    return { typeId, definitionId };
  };

  const add = (who: string, input: Partial<ItemInput>, workspace?: string) =>
    call(who, "POST", "/api/items", { title: "An item", ...input }, workspace);

  /** The id of an item that must be created. */
  const added = async (...input: Parameters<typeof add>): Promise<string> => {
    const response = await add(...input);
    expect(response.statusCode).toBe(201);
    return response.json().id;
  };

  const runsOf = (itemId: string) =>
    rowsOf<RunRow & Record<string, unknown>>(
      sql`select id, definition_id, version, state, position,
                 ended_at is not null as ended
            from core.workflow_runs where item_id = ${itemId}`,
    );

  const stepsOf = (itemId: string) =>
    rowsOf<StepRow & Record<string, unknown>>(
      sql`select position, state, assignee_id, outcome,
                 finished_at is not null as finished
            from core.workflow_run_steps where item_id = ${itemId}
           order by position`,
    );

  /** Everything a created item may write, in Alpha. */
  const counts = async () =>
    (
      await rowsOf(sql`
        select (select count(*)::int from core.items) as items,
               (select count(*)::int from core.item_history) as history,
               (select count(*)::int from core.outbox) as outbox,
               (select count(*)::int from core.workflow_runs) as runs,
               (select count(*)::int from core.workflow_run_steps) as steps`)
    )[0];

  /** Expects that `who` may not create `input`, and that nothing is left. */
  const refused = async (
    who: string,
    input: Partial<ItemInput> & { typeId: string },
  ) => {
    const before = await counts();
    const response = await add(who, input);
    expect(response.json()).toEqual({
      code: "error.workflow.create_not_allowed",
      params: { typeId: input.typeId },
    });
    expect(response.statusCode).toBe(403);
    expect(await counts()).toEqual(before);
  };

  /** The items capability as a module gets it, for `name`. */
  const moduleOf = async (name: string, role: "owner" | "member") => {
    const ctx = createModuleContext({
      services: { db: db(), cache },
      registry: createModuleRegistry([boards]),
      moduleId: "boards",
      orgId: orgA,
      user: { id: ids[name] as string, role },
      log: quietLog,
    });
    const items = await ctx.capability<Items>("items");
    if (!items) throw new Error("items is always present");
    return { ctx, items };
  };

  beforeAll(async () => {
    database = await createTestDatabase();
    cache = await createTestCache();
    await syncMultiTenant(db(), true);
    app = buildTestApp(database.client, cache, { multiTenant: true });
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
    await invite("Admin", "admin");
    await invite("Maker", "member");
    await invite("Other", "member");

    const listed = await done("Owner", "GET", `${BASE}/workspaces`);
    main = listed.workspaces[0].id;
    studio = (
      await done("Owner", "POST", `${BASE}/workspaces`, { name: "Studio" })
    ).id;
    const { roles } = await done("Owner", "GET", `${BASE}/workspace-roles`);
    await done("Owner", "POST", `${BASE}/workspaces/1/members`, {
      userId: ids["Maker"],
      roleId: (roles as { id: string; key: string }[]).find(
        ({ key }) => key === "contributor",
      )?.id,
    });
    for (const [name, keep] of [
      ["News", (id: string) => (news = id)],
      ["Sport", (id: string) => (sport = id)],
    ] as const) {
      keep((await done("Owner", "POST", "/api/items/programmes", { name })).id);
    }
    team = (await done("Owner", "POST", "/api/teams", { name: "Makers" })).team
      .id;
    await done("Owner", "POST", `/api/teams/${team}/members`, {
      userIds: [ids["Maker"]],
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

  describe("which items start one", () => {
    it("none of a free type, whatever the request asks", async () => {
      const { typeId } = await typeWith("free");
      for (const startWorkflow of [undefined, false, true]) {
        const id = await added("Maker", {
          typeId,
          ...(startWorkflow === undefined ? {} : { startWorkflow }),
        });
        expect(await runsOf(id)).toEqual([]);
        expect(await stepsOf(id)).toEqual([]);
      }
    });

    it("none without a type", async () => {
      const id = await added("Maker", { startWorkflow: true });
      expect(await runsOf(id)).toEqual([]);
    });

    it("one of an optional type only when the request asks for it", async () => {
      const { typeId, definitionId } = await typeWith("optional");
      expect(await runsOf(await added("Maker", { typeId }))).toEqual([]);
      expect(
        await runsOf(await added("Maker", { typeId, startWorkflow: false })),
      ).toEqual([]);
      const [run] = await runsOf(
        await added("Maker", { typeId, startWorkflow: true }),
      );
      expect(run).toMatchObject({ definition_id: definitionId, version: 1 });
    });

    it("every one of a required type, also when the request says no", async () => {
      const { typeId, definitionId } = await typeWith("required");
      for (const input of [{ typeId }, { typeId, startWorkflow: false }]) {
        const id = await added("Maker", input);
        expect(await runsOf(id)).toEqual([
          {
            id: expect.any(String),
            definition_id: definitionId,
            version: 1,
            state: "running",
            position: 2,
            ended: false,
          },
        ]);
        // "create" is finished by whoever created it; the next step waits.
        expect(await stepsOf(id)).toEqual([
          {
            position: 1,
            state: "done",
            assignee_id: ids["Maker"],
            outcome: "created",
            finished: true,
          },
          {
            position: 2,
            state: "waiting",
            assignee_id: null,
            outcome: null,
            finished: false,
          },
        ]);
      }
    });

    it("a programme's own workflow in that programme, and the type's outside it", async () => {
      const { typeId, definitionId } = await typeWith("optional");
      const own = await define(typeId, { programmeId: news });
      const started = async (programmeId: string | null) =>
        (await runsOf(await added("Maker", { typeId, programmeId })))[0]
          ?.definition_id;
      // The programme's is required whatever the workspace set.
      expect(await started(news)).toBe(own);
      expect(await started(sport)).toBeUndefined();
      await set(typeId, "required");
      expect(await started(news)).toBe(own);
      expect(await started(sport)).toBe(definitionId);
      expect(await started(null)).toBe(definitionId);
    });

    it("none from a workflow that was turned off, whose people then do not count", async () => {
      const { typeId, definitionId } = await typeWith("required", {
        performer: { kind: "team", teamId: team },
      });
      await refused("Other", { typeId });
      await turn(definitionId, false);
      const id = await added("Other", { typeId, startWorkflow: true });
      expect(await runsOf(id)).toEqual([]);
      await turn(definitionId, true);
      await refused("Other", { typeId });
    });

    it("by the setting of the item's home workspace", async () => {
      const { typeId } = await typeWith("free");
      await set(typeId, "required", 1);
      expect(await runsOf(await added("Maker", { typeId }, main))).toEqual([]);
      expect(
        await runsOf(await added("Maker", { typeId }, studio)),
      ).toHaveLength(1);
    });

    it("with only the step create, one that is done at once", async () => {
      const { typeId } = await typeWith("required", { steps: [] });
      const id = await added("Maker", { typeId });
      expect(await runsOf(id)).toMatchObject([
        { state: "done", position: 1, ended: true },
      ]);
      expect(await stepsOf(id)).toMatchObject([{ position: 1, state: "done" }]);
    });

    it("on the version of that moment, which a later save does not change", async () => {
      const { typeId, definitionId } = await typeWith("required");
      const first = await added("Maker", { typeId });
      await done("Owner", "PUT", `/api/workflows/${definitionId}`, {
        steps: [{ type: "core/create", performer: anyone }],
      });
      const second = await added("Maker", { typeId });
      expect(await runsOf(first)).toMatchObject([
        { version: 1, state: "running" },
      ]);
      expect(await runsOf(second)).toMatchObject([
        { version: 2, state: "done" },
      ]);
    });

    it("none for the items that exist when a type becomes required", async () => {
      const { typeId } = await typeWith("free");
      const id = await added("Maker", { typeId });
      await set(typeId, "required");
      await done("Maker", "PATCH", `/api/items/${id}`, { title: "Renamed" });
      expect(await runsOf(id)).toEqual([]);
    });
  });

  describe("who may create one", () => {
    it("anyone who may create items", async () => {
      const { typeId } = await typeWith("required");
      for (const who of ["Owner", "Admin", "Maker", "Other"]) {
        await added(who, { typeId });
      }
    });

    it("the members of the team only, while it is not archived", async () => {
      const own = (await done("Owner", "POST", "/api/teams", { name: "Own" }))
        .team.id as string;
      await done("Owner", "POST", `/api/teams/${own}/members`, {
        userIds: [ids["Maker"]],
      });
      const { typeId } = await typeWith("required", {
        performer: { kind: "team", teamId: own },
      });
      await added("Maker", { typeId });
      // Owners and admins are no exception.
      for (const who of ["Owner", "Admin", "Other"]) {
        await refused(who, { typeId });
      }
      await done("Owner", "PATCH", `/api/teams/${own}`, { archived: true });
      await refused("Maker", { typeId });
    });

    it("the named person only, or the one named for the item's programme", async () => {
      const { typeId } = await typeWith("required", {
        performer: {
          kind: "person",
          userId: ids["Maker"],
          exceptions: [{ programmeId: news, userId: ids["Other"] }],
        },
      });
      for (const programmeId of [null, sport]) {
        await added("Maker", { typeId, programmeId });
        await refused("Other", { typeId, programmeId });
        await refused("Owner", { typeId, programmeId });
      }
      await added("Other", { typeId, programmeId: news });
      await refused("Maker", { typeId, programmeId: news });
    });

    it("anyone, of an optional type without its workflow", async () => {
      const { typeId } = await typeWith("optional", {
        performer: { kind: "team", teamId: team },
      });
      expect(await runsOf(await added("Other", { typeId }))).toEqual([]);
      await refused("Other", { typeId, startWorkflow: true });
      expect(
        await runsOf(await added("Maker", { typeId, startWorkflow: true })),
      ).toHaveLength(1);
    });

    it("the same in a batch, which is refused as a whole and names the item", async () => {
      const { typeId } = await typeWith("required", {
        performer: { kind: "team", teamId: team },
      });
      const free = (await typeWith("free")).typeId;
      const batch = (who: string) =>
        call(who, "POST", "/api/items/batch", {
          items: [
            { title: "One", typeId: free },
            { title: "Two", typeId },
            { title: "Three", typeId, startWorkflow: false },
          ],
        });
      const before = await counts();
      const response = await batch("Other");
      expect(response.json()).toEqual({
        code: "error.workflow.create_not_allowed",
        params: { typeId, index: 1 },
      });
      expect(response.statusCode).toBe(403);
      expect(await counts()).toEqual(before);

      const { items } = (await batch("Maker")).json();
      const started = await Promise.all(
        (items as { id: string }[]).map(({ id }) => runsOf(id)),
      );
      expect(started.map((runs) => runs.length)).toEqual([0, 1, 1]);
    });
  });

  describe("in a module's own transaction", () => {
    it("starts with the module's transaction, and is rolled back with it", async () => {
      const { typeId } = await typeWith("required");
      const { ctx, items } = await moduleOf("Maker", "member");
      const { id } = await ctx.db.tx((tx) =>
        items.create({ title: "Kept", typeId }, tx),
      );
      expect(await runsOf(id)).toHaveLength(1);
      expect(await stepsOf(id)).toHaveLength(2);

      const before = await counts();
      let inside: unknown;
      await expect(
        ctx.db.tx(async (tx) => {
          const item = await items.create({ title: "Undone", typeId }, tx);
          inside = (
            await tx.execute(
              sql`select (select count(*)::int from core.workflow_runs where item_id = ${item.id}) as runs,
                         (select count(*)::int from core.workflow_run_steps where item_id = ${item.id}) as steps`,
            )
          ).rows[0];
          throw new Error("the module changed its mind");
        }),
      ).rejects.toThrow("the module changed its mind");
      // They were written, and the rollback took them back.
      expect(inside).toEqual({ runs: 1, steps: 2 });
      expect(await counts()).toEqual(before);
    });

    it("leaves nothing of a refused item in a transaction that goes on", async () => {
      const { typeId } = await typeWith("required", {
        performer: { kind: "team", teamId: team },
      });
      const { ctx, items } = await moduleOf("Other", "member");
      const before = await counts();
      const code = await ctx.db.tx(async (tx) => {
        try {
          await items.create({ title: "Refused", typeId }, tx);
          return undefined;
        } catch (error) {
          return error;
        }
      });
      expect(code).toMatchObject({
        code: "error.workflow.create_not_allowed",
        params: { typeId },
      });
      expect(await counts()).toEqual(before);
    });
  });

  // There is no batch change: a batch only creates. So each case is asked of
  // an item created alone and of one created in a batch, and changed by a
  // request and by a module's call, the two ways in.
  describe("a change of an item's type or programme", () => {
    const patched = async (id: string, patch: Record<string, unknown>) => {
      const response = await call("Maker", "PATCH", `/api/items/${id}`, patch);
      return response.statusCode === 200 ? "changed" : response.json();
    };
    const byModule = async (id: string, patch: Record<string, unknown>) => {
      const { items } = await moduleOf("Maker", "member");
      return items.update(id, patch).then(
        () => "changed",
        ({ code, params }: { code: string; params: unknown }) => ({
          code,
          params,
        }),
      );
    };
    const batch = async (input: Partial<ItemInput>): Promise<string> => {
      const { items } = await done("Maker", "POST", "/api/items/batch", {
        items: [
          { title: "First", ...input },
          { title: "Second", ...input },
        ],
      });
      return items[1].id;
    };
    const itemOf = (id: string) => done("Maker", "GET", `/api/items/${id}`);
    const newItemRequired = (typeId: string) => ({
      code: "error.workflow.new_item_required",
      params: { typeId },
    });

    for (const [how, change, make] of [
      ["alone", patched, (input: Partial<ItemInput>) => added("Maker", input)],
      ["alone, by a module", byModule, (input) => added("Maker", input)],
      ["from a batch", patched, batch],
      ["from a batch, by a module", byModule, batch],
    ] as [string, typeof patched, typeof batch][]) {
      it(`is refused when a workflow is then required and it has none: ${how}`, async () => {
        const { typeId } = await typeWith("required");
        const free = (await typeWith("free")).typeId;
        const own = (await typeWith("optional")).typeId;
        await define(own, { programmeId: news });
        for (const [input, patch, named] of [
          // The type, from none and from a free one.
          [{}, { typeId }, typeId],
          [{ typeId: free }, { typeId }, typeId],
          [{ typeId: free }, { typeId, title: "Renamed" }, typeId],
          // The programme, which has a workflow of its own for the type.
          [{ typeId: own }, { programmeId: news }, own],
          [
            { typeId: own, programmeId: sport },
            { programmeId: news, season: 1, episode: 900 },
            own,
          ],
          // Each alone would be allowed.
          [{ typeId: free }, { typeId: own, programmeId: news }, own],
        ] as const) {
          const id = await make(input);
          const before = [await itemOf(id), await counts()];
          expect(await change(id, patch)).toEqual(newItemRequired(named));
          expect([await itemOf(id), await counts()]).toEqual(before);
        }
      });

      it(`is allowed to a free or an optional type, and starts nothing: ${how}`, async () => {
        const free = (await typeWith("free")).typeId;
        const optional = (await typeWith("optional")).typeId;
        const off = await typeWith("required");
        await turn(off.definitionId, false);
        const id = await make({ typeId: free });
        for (const patch of [
          { typeId: optional },
          { programmeId: news },
          { typeId: off.typeId },
          { programmeId: null },
          { typeId: null },
          { typeId: free },
        ]) {
          expect(await change(id, patch)).toBe("changed");
          expect(await itemOf(id)).toMatchObject(patch);
        }
        expect(await runsOf(id)).toEqual([]);
      });

      it(`leaves the workflow an item has as it is, running or ended: ${how}`, async () => {
        const other = (await typeWith("required")).typeId;
        await define(other, { programmeId: news });
        for (const [steps, state] of [
          [[approve], "running"],
          [[], "done"],
        ] as const) {
          const { typeId } = await typeWith("required", { steps: [...steps] });
          const id = await make({ typeId });
          const before = [await runsOf(id), await stepsOf(id)];
          expect(before[0]).toMatchObject([{ state }]);
          for (const patch of [
            { typeId: other },
            { programmeId: news },
            { typeId: null },
            { typeId },
          ]) {
            expect(await change(id, patch)).toBe("changed");
          }
          expect([await runsOf(id), await stepsOf(id)]).toEqual(before);
        }
      });

      it(`refuses nothing else of an item older than the requirement: ${how}`, async () => {
        const { typeId } = await typeWith("free");
        const source = await added("Maker", {});
        const id = await make({ typeId });
        expect(await change(id, { programmeId: sport })).toBe("changed");
        await set(typeId, "required");
        const { entries } = await done("Maker", "GET", "/api/items/kinds");
        for (const patch of [
          { title: "Renamed" },
          { description: "Described" },
          { season: 7 },
          // The type and the programme it has already are no change.
          { typeId, programmeId: sport, title: "Renamed again" },
          { madeFromId: source, madeFromKindId: entries[0].id },
        ]) {
          expect(await change(id, patch)).toBe("changed");
          expect(await itemOf(id)).toMatchObject(patch);
        }
        expect(await itemOf(id)).toMatchObject({ typeId, programmeId: sport });
        expect(await runsOf(id)).toEqual([]);
      });

      it(`is allowed where a workflow was required already, and starts none: ${how}`, async () => {
        const { typeId } = await typeWith("free");
        const other = (await typeWith("required")).typeId;
        const id = await make({ typeId });
        await set(typeId, "required");
        await define(typeId, { programmeId: news });
        for (const patch of [
          { programmeId: sport },
          { programmeId: null },
          // This programme has a definition of its own for the type.
          { programmeId: news },
          { programmeId: sport },
          { typeId: other },
        ]) {
          expect(await change(id, patch)).toBe("changed");
          expect(await itemOf(id)).toMatchObject(patch);
        }
        expect(await runsOf(id)).toEqual([]);
        // Once it has left the requirement, it does not come back to it.
        expect(await change(id, { typeId: null })).toBe("changed");
        expect(await change(id, { typeId })).toEqual(newItemRequired(typeId));
      });
    }

    it("goes by the setting of the item's home workspace, for whoever changes it", async () => {
      const { typeId } = await typeWith("free");
      await set(typeId, "required", 1);
      const here = await added("Maker", {}, main);
      const there = await added("Maker", {}, studio);
      await done("Owner", "PATCH", `/api/items/${here}`, { typeId });
      for (const who of ["Owner", "Other"]) {
        const response = await call(who, "PATCH", `/api/items/${there}`, {
          typeId,
        });
        expect(response.json()).toEqual(newItemRequired(typeId));
        expect(response.statusCode).toBe(409);
      }
    });

    it("does not count a move to a workspace where the type is required", async () => {
      const { typeId } = await typeWith("free");
      await set(typeId, "required", 1);
      const id = await added("Maker", { typeId }, main);
      await done("Admin", "POST", `/api/items/${id}/move`, {
        workspaceId: studio,
      });
      expect(await itemOf(id)).toMatchObject({ typeId });
      expect(await runsOf(id)).toEqual([]);
    });
  });

  describe("what the form asks before", () => {
    const ask = (who: string, query: string, workspace?: string) =>
      call(
        who,
        "GET",
        `/api/items/new/workflow?${query}`,
        undefined,
        workspace,
      );

    it("says what a new item of the type would do, in the request's workspace", async () => {
      const { typeId } = await typeWith("optional");
      await define(typeId, { programmeId: news });
      for (const [query, workspace, mode] of [
        [`typeId=${typeId}`, main, "optional"],
        [`typeId=${typeId}`, studio, "free"],
        [`typeId=${typeId}&programmeId=${sport}`, main, "optional"],
        [`typeId=${typeId}&programmeId=${news}`, main, "required"],
        [`typeId=${typeId}&programmeId=${news}`, studio, "required"],
      ] as const) {
        const response = await ask("Maker", query, workspace);
        expect(response.json()).toEqual({ mode });
        expect(response.statusCode).toBe(200);
      }
      await set(typeId, "required");
      expect((await ask("Maker", `typeId=${typeId}`, main)).json()).toEqual({
        mode: "required",
      });
    });

    it("tells nothing of a workspace the person cannot open, or of another organization", async () => {
      const { typeId } = await typeWith("required");
      const query = `typeId=${typeId}`;
      expect((await ask("Other", query, studio)).statusCode).toBe(403);
      expect((await ask("Outsider", query, main)).statusCode).toBe(403);
      expect((await ask("Outsider", query)).json()).toEqual({ mode: "free" });
      expect((await ask("Nobody", query)).statusCode).toBe(401);
    });
  });

  describe("the tables", () => {
    let typeId: string;
    let itemId: string;
    beforeAll(async () => {
      ({ typeId } = await typeWith("required"));
      itemId = await added("Maker", { typeId });
    });

    const everyRow = (table: string) =>
      sql`select 1 from core.${sql.identifier(table)} where item_id = ${itemId}`;
    const TABLES = ["workflow_runs", "workflow_run_steps"];

    it("show a run to whoever sees its item, and to no other organization", async () => {
      for (const [table, rows] of [
        ["workflow_runs", 1],
        ["workflow_run_steps", 2],
      ] as const) {
        for (const name of ["Owner", "Maker", "Other"]) {
          const actor = { userId: ids[name] as string };
          expect(await run(orgA, actor, everyRow(table))).toBe(rows);
        }
        for (const actor of [
          { userId: ids["Outsider"] as string },
          "whole-organization",
        ] as const) {
          expect(await run(orgB, actor, everyRow(table))).toBe(0);
        }
        // Without an organization there is nothing to see.
        expect((await db().execute(everyRow(table))).rows).toEqual([]);
      }
    });

    it("take nothing from another organization", async () => {
      const [row] = await runsOf(itemId);
      for (const statement of [
        sql`insert into core.workflow_runs
              (org_id, id, item_id, definition_id, version, state, position)
            values (${orgA}, gen_random_uuid(), ${itemId}, ${row?.definition_id}, 1, 'cancelled', 1)`,
        sql`insert into core.workflow_run_steps
              (org_id, run_id, item_id, position, state)
            values (${orgA}, ${row?.id}, ${itemId}, 3, 'waiting')`,
      ]) {
        expect(await run(orgB, "whole-organization", statement)).toBe("42501");
      }
    });

    it("never move a run to another version, for anyone", async () => {
      const before = [await runsOf(itemId), await stepsOf(itemId)];
      for (const actor of [
        { userId: ids["Owner"] as string },
        "whole-organization",
      ] as const) {
        expect(
          await run(
            orgA,
            actor,
            sql`update core.workflow_runs set version = 2`,
          ),
        ).toBe("23514");
        for (const table of TABLES) {
          expect(
            await run(
              orgA,
              actor,
              sql`delete from core.${sql.identifier(table)}`,
            ),
          ).toBe(0);
        }
      }
      expect([await runsOf(itemId), await stepsOf(itemId)]).toEqual(before);
    });

    it("keep one running workflow for an item", async () => {
      const [row] = await runsOf(itemId);
      expect(
        await run(
          orgA,
          "whole-organization",
          sql`insert into core.workflow_runs
                (org_id, id, item_id, definition_id, version, state, position)
              values (${orgA}, gen_random_uuid(), ${itemId}, ${row?.definition_id}, 1, 'running', 1)`,
        ),
      ).toBe("23505");
    });

    it("stay with an item that moves or is trashed, and go when it is removed", async () => {
      const id = await added("Maker", { typeId });
      await done("Owner", "POST", `/api/items/${id}/move`, {
        workspaceId: studio,
      });
      await done("Owner", "POST", `/api/items/${id}/trash`);
      expect(await runsOf(id)).toHaveLength(1);
      await done("Owner", "DELETE", `/api/items/${id}`);
      expect(await runsOf(id)).toEqual([]);
      expect(await stepsOf(id)).toEqual([]);
    });

    it("go with the organization", async () => {
      const { orgId } = await done("Owner", "POST", "/api/organizations", {
        name: "Gamma",
        slug: "gamma",
      });
      await done("Owner", "POST", "/api/session/organization", { orgId });
      const gamma = await typeWith("required");
      await added("Owner", { typeId: gamma.typeId });
      await done("Owner", "POST", "/api/session/organization", { orgId: orgA });
      const all = (table: string) =>
        run(
          orgId,
          "whole-organization",
          sql`select 1 from core.${sql.identifier(table)}`,
        );
      expect(await all("workflow_runs")).toBe(1);
      expect(
        await run(
          orgId,
          "whole-organization",
          sql`delete from core.organization where org_id = ${orgId}`,
        ),
      ).toBe(1);
      for (const table of TABLES) expect(await all(table)).toBe(0);
    });
  });
});
