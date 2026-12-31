// Workflow definitions (#173; module contract, section 14): the check before
// a definition is saved or turned on, versions that never change, who may
// use the routes, and what Row-Level Security keeps to one organization and
// to its owners and admins.
import { randomUUID } from "node:crypto";
import {
  type Cache,
  defineModule,
  defineWorkflowStep,
  openSetup,
  setModuleEnabled,
  syncMultiTenant,
  withOrgContext,
} from "@mediaapp/core/host";
import type { Workflow, WorkflowProblem } from "@mediaapp/shared";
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
} from "./testing.ts";

const PASSWORD = "correct horse battery";
const DENIED = { code: "error.permission.denied", params: {} };

/** Only tests install these. `studio` is turned on in Alpha, `desk` is not. */
const studio = defineModule({
  id: "studio",
  workflowSteps: [
    defineWorkflowStep({
      id: "shoot",
      name: "studio.steps.shoot",
      performedBy: "person",
      outcomes: ["done"],
      settings: z.strictObject({
        label: z.string().trim().min(1).max(10),
        days: z.number().int().default(1),
      }),
    }),
    defineWorkflowStep({
      id: "copy",
      name: "studio.steps.copy",
      performedBy: "system",
      run: () => undefined,
      outcomes: ["done"],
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

const TABLES = [
  "workflow_definitions",
  "workflow_versions",
  "workflow_steps",
  "workflow_step_people",
] as const;

type Step = Record<string, unknown>;

const anyone = { kind: "anyone" };
const create: Step = { type: "core/create", performer: anyone };
const shoot: Step = {
  type: "studio/shoot",
  settings: { label: "Shoot" },
  performer: anyone,
};
const copy: Step = { type: "studio/copy" };
const approve: Step = { type: "core/approve", performer: anyone, returnTo: 1 };
const check: Step = { type: "desk/check", performer: anyone };

describe("workflow definitions", () => {
  let database: TestDatabase;
  let cache: Cache;
  let app: FastifyInstance;
  let orgA: string;
  let orgB: string;
  const cookies: Record<string, string> = {};
  const ids: Record<string, string> = {};
  let team: string;
  let archivedTeam: string;
  let programme: string;
  let otherProgramme: string;
  /** A team, a programme and a type of Beta. */
  const beta = { team: "", programme: "", type: "" };

  const db = () => database.client.db;

  /** Runs `work` as one user, or as core for the whole organization. */
  const inOrg = <T>(
    orgId: string,
    actor: { userId: string } | "whole-organization",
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

  const call = (
    who: string,
    method: "GET" | "POST" | "PUT" | "PATCH",
    url: string,
    payload?: Record<string, unknown>,
  ) =>
    app.inject({
      method,
      url,
      headers: { origin: TEST_ORIGIN, cookie: cookies[who] ?? "" },
      ...(payload === undefined ? {} : { payload }),
    });

  /** Calls as the owner, who must succeed, and gives the answer. */
  const done = async (
    method: "GET" | "POST" | "PUT" | "PATCH",
    url: string,
    payload?: Record<string, unknown>,
    who = "Owner",
  ) => {
    const response = await call(who, method, url, payload);
    expect(response.body).not.toContain('"code"');
    expect(response.statusCode).toBeLessThan(300);
    return response.json();
  };

  const select = async (who: string, orgId: string) => {
    const response = await call(who, "POST", "/api/session/organization", {
      orgId,
    });
    expect(response.statusCode).toBe(204);
  };

  const invite = async (name: string, role: "owner" | "admin" | "member") => {
    const { link } = await done(
      "POST",
      "/api/organizations/current/invitations",
      { email: `${name.toLowerCase()}@example.com`, role },
    );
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
  /** A new item type, so a test's definition is the type's first. */
  const newType = async () => {
    types += 1;
    const { id } = await done("POST", "/api/items/types", {
      name: `Type ${types}`,
    });
    return id as string;
  };

  /** A saved definition of a new type. */
  const saved = async (steps: Step[]): Promise<Workflow> =>
    done("POST", "/api/workflows", { typeId: await newType(), steps });

  /** The problems a save of `steps` is refused with. */
  const problemsOf = async (steps: Step[]): Promise<WorkflowProblem[]> => {
    const response = await call("Owner", "POST", "/api/workflows", {
      typeId: await newType(),
      steps,
    });
    expect(response.json()).toMatchObject({
      code: "error.workflow.incomplete",
    });
    expect(response.statusCode).toBe(409);
    return response.json().params.problems;
  };

  /** Every row of the four tables, read as core for one organization. */
  const rowsOf = (orgId: string) =>
    inOrg(orgId, "whole-organization", async (tx) => {
      const rows: Record<string, unknown[]> = {};
      for (const table of TABLES) {
        rows[table] = (
          await tx.execute(
            sql`select to_jsonb(t) as row from ${sql.identifier("core")}.${sql.identifier(table)} t
                 order by to_jsonb(t)::text`,
          )
        ).rows.map(({ row }) => row);
      }
      return rows;
    });

  /** The rows of one version of a definition and of its steps. */
  const versionRows = async (id: string, version: number) => {
    const all = await rowsOf(orgA);
    return Object.fromEntries(
      TABLES.slice(1).map((table) => [
        table,
        (all[table] as { definition_id: string; version: number }[]).filter(
          (row) => row.definition_id === id && row.version === version,
        ),
      ]),
    );
  };

  beforeAll(async () => {
    database = await createTestDatabase();
    cache = await createTestCache();
    await syncMultiTenant(db(), true);
    app = buildTestApp(database.client, cache, { multiTenant: true }, {}, [
      studio,
      desk,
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

    orgB = (
      await done("POST", "/api/organizations", { name: "Beta", slug: "beta" })
    ).orgId;
    await select("Owner", orgB);
    await invite("Outsider", "owner");
    beta.team = (await done("POST", "/api/teams", { name: "Betas" })).team.id;
    beta.programme = (
      await done("POST", "/api/items/programmes", { name: "Beta show" })
    ).id;
    beta.type = (
      await done("POST", "/api/items/types", { name: "Beta type" })
    ).id;
    await select("Owner", orgA);

    await invite("Admin", "admin");
    await invite("Member", "member");
    team = (await done("POST", "/api/teams", { name: "Editors" })).team.id;
    archivedTeam = (await done("POST", "/api/teams", { name: "Old" })).team.id;
    await done("PATCH", `/api/teams/${archivedTeam}`, { archived: true });
    programme = (await done("POST", "/api/items/programmes", { name: "News" }))
      .id;
    otherProgramme = (
      await done("POST", "/api/items/programmes", { name: "Sport" })
    ).id;
    await setModuleEnabled(
      { db: db(), cache },
      app.modules,
      orgA,
      "studio",
      true,
    );
  });

  afterAll(async () => {
    await app.close();
    cache.disconnect();
    await database.drop();
  });

  describe("saving", () => {
    it("keeps every way of choosing a person, and settings as the type gives them", async () => {
      const exceptions = [
        { programmeId: programme, userId: ids["Admin"] },
        { programmeId: otherProgramme, userId: ids["Member"] },
      ].sort((a, b) => a.programmeId.localeCompare(b.programmeId));
      const created = await saved([
        { type: "core/create", performer: { kind: "team", teamId: team } },
        {
          type: "studio/shoot",
          settings: { label: "  Day one " },
          performer: { kind: "assigned", teamId: team },
        },
        copy,
        {
          type: "core/approve",
          performer: { kind: "person", userId: ids["Owner"], exceptions },
          returnTo: 2,
        },
        approve,
      ]);
      expect(created).toMatchObject({
        programmeId: null,
        version: 1,
        active: false,
        steps: [
          {
            type: "core/create",
            settings: {},
            performer: { kind: "team", teamId: team },
            returnTo: null,
          },
          {
            type: "studio/shoot",
            settings: { label: "Day one", days: 1 },
            performer: { kind: "assigned", teamId: team },
            returnTo: null,
          },
          {
            type: "studio/copy",
            settings: {},
            performer: null,
            returnTo: null,
          },
          {
            type: "core/approve",
            settings: {},
            performer: { kind: "person", userId: ids["Owner"], exceptions },
            returnTo: 2,
          },
          {
            type: "core/approve",
            settings: {},
            performer: { kind: "anyone" },
            returnTo: 1,
          },
        ],
      });
      // Read back as it was answered, and savable as it was read.
      expect(await done("GET", `/api/workflows/${created.id}`)).toEqual(
        created,
      );
      const again = await done("PUT", `/api/workflows/${created.id}`, {
        steps: created.steps,
      });
      expect(again.steps).toEqual(created.steps);
      expect(again.version).toBe(2);
    });

    it("writes a new version and leaves the earlier one as it was", async () => {
      const first = await saved([
        create,
        {
          ...shoot,
          performer: {
            kind: "person",
            userId: ids["Member"],
            exceptions: [{ programmeId: programme, userId: ids["Admin"] }],
          },
        },
      ]);
      const before = await versionRows(first.id, 1);
      expect(before["workflow_versions"]).toHaveLength(1);
      expect(before["workflow_steps"]).toHaveLength(2);
      expect(before["workflow_step_people"]).toHaveLength(1);

      const second = await done(
        "PUT",
        `/api/workflows/${first.id}`,
        { steps: [create, approve] },
        "Admin",
      );
      expect(second).toMatchObject({ id: first.id, version: 2 });
      expect(second.steps.map(({ type }: { type: string }) => type)).toEqual([
        "core/create",
        "core/approve",
      ]);
      expect(await versionRows(first.id, 1)).toEqual(before);
      expect(await versionRows(first.id, 2)).toMatchObject({
        workflow_versions: [{ created_by: ids["Admin"] }],
      });
    });

    it("gives two saves at the same moment a version each", async () => {
      const { id } = await saved([create]);
      const both = await Promise.all(
        [
          [create, shoot],
          [create, approve],
        ].map((steps) => done("PUT", `/api/workflows/${id}`, { steps })),
      );
      expect(both.map(({ version }) => version).sort()).toEqual([2, 3]);
      const current = both.find(({ version }) => version === 3);
      expect((await done("GET", `/api/workflows/${id}`)).steps).toEqual(
        current.steps,
      );
    });

    it("leaves the definition as it was when a save is refused", async () => {
      const before = await saved([create, shoot]);
      const refused = await call(
        "Owner",
        "PUT",
        `/api/workflows/${before.id}`,
        { steps: [create, { ...shoot, performer: null }] },
      );
      expect(refused.statusCode).toBe(409);
      expect(await done("GET", `/api/workflows/${before.id}`)).toEqual(before);
      expect((await versionRows(before.id, 2))["workflow_versions"]).toEqual(
        [],
      );
    });

    it("has one definition for a type, and one for it in each programme", async () => {
      const typeId = await newType();
      const own = { typeId, steps: [create] };
      const forNews = { ...own, programmeId: programme };
      const first = await done("POST", "/api/workflows", own);
      const second = await done("POST", "/api/workflows", forNews);
      expect(second.programmeId).toBe(programme);
      for (const payload of [own, forNews]) {
        const again = await call("Owner", "POST", "/api/workflows", payload);
        expect(again.statusCode).toBe(409);
        expect(again.json().code).toBe("error.workflow.exists");
      }
      const { workflows } = await done("GET", "/api/workflows");
      expect(
        workflows.filter((entry: Workflow) => entry.typeId === typeId),
      ).toEqual(
        [first, second].map((entry) =>
          Object.fromEntries(
            Object.entries(entry).filter(([key]) => key !== "steps"),
          ),
        ),
      );
    });

    it("refuses a type, a programme and a definition that do not exist", async () => {
      const nothing = randomUUID();
      const typeId = await newType();
      for (const [method, url, payload, code] of [
        ["POST", "", { typeId: nothing }, "error.item_type.not_found"],
        ["POST", "", { typeId: beta.type }, "error.item_type.not_found"],
        [
          "POST",
          "",
          { typeId, programmeId: beta.programme },
          "error.programme.not_found",
        ],
        ["PUT", `/${nothing}`, {}, "error.workflow.not_found"],
      ] as const) {
        const response = await call("Owner", method, `/api/workflows${url}`, {
          ...payload,
          steps: [create],
        });
        expect(response.json().code).toBe(code);
        expect(response.statusCode).toBe(404);
      }
    });

    it("refuses text that the database cannot store, before it gets there", async () => {
      for (const label of ["a\u0000b", "a\ud800b"]) {
        const response = await app.inject({
          method: "POST",
          url: "/api/workflows",
          headers: {
            origin: TEST_ORIGIN,
            cookie: cookies["Owner"] ?? "",
            "content-type": "application/json",
          },
          payload: JSON.stringify({
            typeId: randomUUID(),
            steps: [create, { ...shoot, settings: { label } }],
          }),
        });
        expect(response.json()).toMatchObject({
          code: "error.request.invalid",
          params: { issues: [{ field: "steps.1.settings" }] },
        });
      }
    });
  });

  describe("an incomplete definition", () => {
    const person = (fields: Record<string, unknown>) => ({
      ...shoot,
      performer: { kind: "person", ...fields },
    });
    const team2 = (kind: string, teamId?: string | null) => ({
      ...shoot,
      performer: { kind, teamId },
    });

    // Each case: the steps, and every problem they are refused with.
    const cases: [string, () => Step[], () => unknown[]][] = [
      ["no steps", () => [], () => [{ step: 1, code: "create_missing" }]],
      [
        "another first step",
        () => [shoot],
        () => [{ step: 1, code: "create_missing" }],
      ],
      [
        'a second "create"',
        () => [create, create],
        () => [{ step: 2, code: "create_not_first" }],
      ],
      [
        "a step type nobody declares",
        () => [create, { ...shoot, type: "studio/dance" }],
        () => [{ step: 2, code: "type_unavailable" }],
      ],
      [
        "a step type of a disabled module",
        () => [create, check],
        () => [{ step: 2, code: "type_unavailable" }],
      ],
      [
        "settings not filled in",
        () => [create, { type: "studio/shoot", performer: anyone }],
        () => [
          {
            step: 2,
            code: "settings_invalid",
            issues: [{ in: "body", field: "label", code: "missing" }],
          },
        ],
      ],
      [
        "settings the type refuses",
        () => [
          create,
          { ...shoot, settings: { label: "x".repeat(11), color: "red" } },
        ],
        () => [
          {
            step: 2,
            code: "settings_invalid",
            issues: [
              { in: "body", field: "label", code: "too_long", maximum: 10 },
              { in: "body", field: "color", code: "unknown_field" },
            ],
          },
        ],
      ],
      [
        "settings for a type that has none",
        () => [create, { ...copy, settings: { a: 1 } }],
        () => [
          {
            step: 2,
            code: "settings_invalid",
            issues: [{ in: "body", field: "a", code: "unknown_field" }],
          },
        ],
      ],
      [
        "nobody chosen",
        () => [{ type: "core/create" }, { ...shoot, performer: null }],
        () => [
          { step: 1, code: "performer_missing" },
          { step: 2, code: "performer_missing" },
        ],
      ],
      [
        "a person for a step the system does",
        () => [create, { ...copy, performer: anyone }],
        () => [{ step: 2, code: "performer_not_allowed" }],
      ],
      [
        'a manager who chooses who may "create"',
        () => [
          { ...create, performer: { kind: "assigned", teamId: team } },
          shoot,
        ],
        () => [{ step: 1, code: "performer_not_allowed" }],
      ],
      [
        "no team",
        () => [create, team2("team"), team2("assigned", null)],
        () => [
          { step: 2, code: "team_missing" },
          { step: 3, code: "team_missing" },
        ],
      ],
      [
        "a team that is not there, and one of another organization",
        () => [
          create,
          team2("team", randomUUID()),
          team2("assigned", beta.team),
        ],
        () => [
          { step: 2, code: "team_not_found" },
          { step: 3, code: "team_not_found" },
        ],
      ],
      [
        "an archived team",
        () => [create, team2("team", archivedTeam)],
        () => [{ step: 2, code: "team_archived" }],
      ],
      [
        "no person",
        () => [create, person({})],
        () => [{ step: 2, code: "person_missing" }],
      ],
      [
        "a person of another organization",
        () => [create, person({ userId: ids["Outsider"] })],
        () => [{ step: 2, code: "person_not_member" }],
      ],
      [
        "exceptions without a person, a member or a programme",
        () => [
          create,
          person({
            userId: ids["Owner"],
            exceptions: [
              { programmeId: programme },
              { programmeId: otherProgramme, userId: ids["Outsider"] },
              { programmeId: beta.programme, userId: ids["Owner"] },
              { programmeId: programme, userId: ids["Owner"] },
            ],
          }),
        ],
        () => [
          { step: 2, code: "person_missing", programmeId: programme },
          { step: 2, code: "person_not_member", programmeId: otherProgramme },
          {
            step: 2,
            code: "programme_not_found",
            programmeId: beta.programme,
          },
          { step: 2, code: "programme_repeated", programmeId: programme },
        ],
      ],
      [
        "an approval that returns nowhere",
        () => [create, { type: "core/approve", performer: anyone }],
        () => [{ step: 2, code: "return_missing" }],
      ],
      [
        "a return to itself, and to a later step",
        () => [
          create,
          { ...approve, returnTo: 2 },
          { ...approve, returnTo: 4 },
        ],
        () => [
          { step: 2, code: "return_not_earlier" },
          { step: 3, code: "return_not_earlier" },
        ],
      ],
      [
        "a return from a step that is no approval",
        () => [create, { ...shoot, returnTo: 1 }],
        () => [{ step: 2, code: "return_not_allowed" }],
      ],
    ];
    for (const [name, steps, problems] of cases) {
      it(`is refused: ${name}`, async () => {
        expect(await problemsOf(steps())).toEqual(problems());
      });
    }

    it("names everything that is missing at once, by step", async () => {
      expect(
        await problemsOf([
          { type: "studio/shoot" },
          { type: "core/approve", performer: { kind: "team" } },
          check,
        ]),
      ).toMatchObject([
        { step: 1, code: "create_missing" },
        { step: 1, code: "settings_invalid" },
        { step: 1, code: "performer_missing" },
        { step: 2, code: "return_missing" },
        { step: 2, code: "team_missing" },
        { step: 3, code: "type_unavailable" },
      ]);
    });
  });

  describe("the step types", () => {
    it("are core's and those of the modules that are on, with their settings", async () => {
      expect(await done("GET", "/api/workflows/step-types")).toEqual({
        stepTypes: [
          {
            type: "core/create",
            moduleId: "core",
            name: "app.workflow.step.create",
            performedBy: "person",
            settings: [],
          },
          {
            type: "core/work",
            moduleId: "core",
            name: "app.workflow.step.work",
            performedBy: "person",
            settings: [
              {
                name: "instructions",
                kind: "text",
                required: false,
                maxLength: 2000,
              },
            ],
          },
          {
            type: "core/approve",
            moduleId: "core",
            name: "app.workflow.step.approve",
            performedBy: "person",
            settings: [],
          },
          {
            type: "studio/shoot",
            moduleId: "studio",
            name: "studio.steps.shoot",
            performedBy: "person",
            settings: [
              { name: "label", kind: "text", required: true, maxLength: 10 },
              { name: "days", kind: "number", required: false, default: 1 },
            ],
          },
          {
            type: "studio/copy",
            moduleId: "studio",
            name: "studio.steps.copy",
            performedBy: "system",
            settings: [],
          },
        ],
      });
    });
  });

  describe("the on/off switch", () => {
    const turn = (id: string, active: boolean) =>
      call("Owner", "PUT", `/api/workflows/${id}/active`, { active });

    it("starts off, turns on and off, and stays on through a save", async () => {
      const created = await saved([create, shoot]);
      expect(created.active).toBe(false);
      for (const active of [true, true]) {
        const response = await turn(created.id, active);
        expect(response.statusCode).toBe(200);
        expect(response.json()).toMatchObject({ active, version: 1 });
        expect(response.json().steps).toEqual(created.steps);
      }
      const next = await done("PUT", `/api/workflows/${created.id}`, {
        steps: [create],
      });
      expect(next).toMatchObject({ active: true, version: 2 });
      expect((await turn(created.id, false)).json()).toMatchObject({
        active: false,
        version: 2,
      });
    });

    it("is not turned on while the definition is incomplete, but can be turned off", async () => {
      const members = await done("POST", "/api/teams", { name: "Leaving" });
      const teamId = members.team.id as string;
      const { id } = await saved([
        create,
        { ...shoot, performer: { kind: "team", teamId } },
      ]);
      expect((await turn(id, true)).statusCode).toBe(200);
      await done("PATCH", `/api/teams/${teamId}`, { archived: true });
      const off = await turn(id, false);
      expect(off.json()).toMatchObject({ active: false });

      const on = await turn(id, true);
      expect(on.statusCode).toBe(409);
      expect(on.json()).toEqual({
        code: "error.workflow.incomplete",
        params: { problems: [{ step: 2, code: "team_archived" }] },
      });
      expect(await done("GET", `/api/workflows/${id}`)).toMatchObject({
        active: false,
      });
    });

    it("is not turned on while a module it uses is off", async () => {
      const setDesk = (enabled: boolean) =>
        setModuleEnabled(
          { db: db(), cache },
          app.modules,
          orgA,
          "desk",
          enabled,
        );
      await setDesk(true);
      const { id } = await saved([create, check]);
      await setDesk(false);
      const refused = await turn(id, true);
      expect(refused.json()).toEqual({
        code: "error.workflow.incomplete",
        params: { problems: [{ step: 2, code: "type_unavailable" }] },
      });
      await setDesk(true);
      expect((await turn(id, true)).json()).toMatchObject({ active: true });
      await setDesk(false);
    });
  });

  describe("who may use it", () => {
    let id: string;
    let typeId: string;
    beforeAll(async () => {
      ({ id, typeId } = await saved([create, shoot]));
    });

    /** Every route, aimed at a definition of Alpha. */
    const requests = () =>
      [
        ["GET", "/api/workflows", undefined],
        ["GET", "/api/workflows/step-types", undefined],
        ["GET", `/api/workflows/${id}`, undefined],
        ["POST", "/api/workflows", { typeId, steps: [create] }],
        ["PUT", `/api/workflows/${id}`, { steps: [create] }],
        ["PUT", `/api/workflows/${id}/active`, { active: true }],
      ] as const;

    it("refuses a member on every route, and changes nothing", async () => {
      const before = await rowsOf(orgA);
      for (const [method, url, payload] of requests()) {
        const response = await call("Member", method, url, payload);
        expect(response.json()).toEqual(DENIED);
        expect(response.statusCode).toBe(403);
      }
      expect(await rowsOf(orgA)).toEqual(before);
    });

    it("refuses an admin demoted while the request runs", async () => {
      await invite("Demoted", "admin");
      // The first read keeps the role in the cache; the row changes under it.
      expect((await call("Demoted", "GET", "/api/workflows")).statusCode).toBe(
        200,
      );
      await inOrg(orgA, "whole-organization", (tx) =>
        tx.execute(
          sql`update core.membership set role = 'member'
               where org_id = ${orgA} and user_id = ${ids["Demoted"]}`,
        ),
      );
      const before = await rowsOf(orgA);
      const fresh = { typeId: await newType(), steps: [create] };
      for (const [method, url, payload] of [
        ["POST", "/api/workflows", fresh],
        ["PUT", `/api/workflows/${id}`, { steps: [create] }],
        ["PUT", `/api/workflows/${id}/active`, { active: true }],
      ] as const) {
        const response = await call("Demoted", method, url, payload);
        expect(response.json()).toEqual(DENIED);
        expect(response.statusCode).toBe(403);
      }
      expect(await rowsOf(orgA)).toEqual(before);
    });

    it("lets an admin read them", async () => {
      expect((await call("Admin", "GET", "/api/workflows")).statusCode).toBe(
        200,
      );
    });

    it("shows another organization nothing, and lets it change nothing", async () => {
      const before = await rowsOf(orgA);
      for (const [method, url, payload] of requests()) {
        const response = await call("Outsider", method, url, payload);
        if (url === "/api/workflows" && method === "GET") {
          expect(response.json()).toEqual({ workflows: [] });
        } else if (url === "/api/workflows/step-types") {
          // Beta has turned no module on: core's own, and nothing of Alpha's.
          const { stepTypes } = response.json();
          expect(stepTypes.map(({ type }: { type: string }) => type)).toEqual([
            "core/create",
            "core/work",
            "core/approve",
          ]);
        } else {
          expect(response.statusCode).toBe(404);
        }
      }
      expect(await rowsOf(orgA)).toEqual(before);
      expect(Object.values(await rowsOf(orgB)).flat()).toEqual([]);
    });

    it("refuses a request without a session, or from another origin", async () => {
      expect((await call("Nobody", "GET", "/api/workflows")).statusCode).toBe(
        401,
      );
      const foreign = await app.inject({
        method: "PUT",
        url: `/api/workflows/${id}/active`,
        headers: {
          origin: "https://elsewhere.example",
          cookie: cookies["Owner"] ?? "",
        },
        payload: { active: true },
      });
      expect(foreign.statusCode).toBe(403);
    });
  });

  describe("the database", () => {
    const table = (name: string) =>
      sql`${sql.identifier("core")}.${sql.identifier(name)}`;
    /** Runs one statement in Alpha, in its own transaction. */
    const as = (
      actor: { userId: string } | "whole-organization",
      statement: ReturnType<typeof sql>,
      orgId = orgA,
    ) =>
      inOrg(orgId, actor, (tx) => tx.execute(statement)).then(
        ({ rowCount }) => rowCount,
        (error: { cause?: { code?: string } }) => error.cause?.code,
      );
    const REFUSED = "42501";
    let definition: Workflow;

    beforeAll(async () => {
      definition = await saved([
        create,
        {
          ...shoot,
          performer: {
            kind: "person",
            userId: ids["Owner"],
            exceptions: [{ programmeId: programme, userId: ids["Admin"] }],
          },
        },
      ]);
    });

    it("forces Row-Level Security on every workflow table", async () => {
      const { rows } = await db().execute(
        sql`select relname from pg_class
             where relnamespace = 'core'::regnamespace
               and relname like 'workflow\\_%' and relkind = 'r'
               and relrowsecurity and relforcerowsecurity
             order by relname`,
      );
      expect(rows.map(({ relname }) => relname)).toEqual(
        [
          ...TABLES,
          "workflow_history",
          "workflow_run_steps",
          "workflow_runs",
          "workflow_type_settings",
        ].sort(),
      );
    });

    it("never changes or removes a version or its steps, for anyone", async () => {
      const before = await versionRows(definition.id, 1);
      for (const actor of [
        { userId: ids["Owner"] as string },
        "whole-organization",
      ] as const) {
        for (const name of TABLES.slice(1)) {
          expect(
            await as(actor, sql`update ${table(name)} set version = 7`),
          ).toBe(0);
          expect(await as(actor, sql`delete from ${table(name)}`)).toBe(0);
        }
        // Nor does a version gain a step or an exception later.
        expect(
          await as(
            actor,
            sql`insert into core.workflow_steps
                  (org_id, definition_id, version, position, step_type, settings)
                values (${orgA}, ${definition.id}, 1, 3, 'studio/copy', '{}')`,
          ),
        ).toBe(REFUSED);
        expect(
          await as(
            actor,
            sql`insert into core.workflow_step_people
                  (org_id, definition_id, version, position, programme_id, user_id)
                values (${orgA}, ${definition.id}, 1, 2, ${otherProgramme}, ${ids["Owner"]})`,
          ),
        ).toBe(REFUSED);
      }
      expect(await versionRows(definition.id, 1)).toEqual(before);
    });

    it("lets a member write nothing", async () => {
      const member = { userId: ids["Member"] as string };
      expect(
        await as(
          member,
          sql`update core.workflow_definitions set active = true`,
        ),
      ).toBe(0);
      expect(
        await as(
          member,
          sql`insert into core.workflow_definitions (org_id, type_id, programme_id)
              values (${orgA}, ${definition.typeId}, ${programme})`,
        ),
      ).toBe(REFUSED);
      expect(
        await as(
          member,
          sql`insert into core.workflow_versions (org_id, definition_id, version)
              values (${orgA}, ${definition.id}, 2)`,
        ),
      ).toBe(REFUSED);
    });

    it("shows and gives another organization nothing", async () => {
      for (const name of TABLES) {
        expect(
          await as(
            "whole-organization",
            sql`select 1 from ${table(name)}`,
            orgB,
          ),
        ).toBe(0);
      }
      expect(
        await as(
          "whole-organization",
          sql`update core.workflow_definitions set active = true`,
          orgB,
        ),
      ).toBe(0);
      expect(
        await as(
          "whole-organization",
          sql`insert into core.workflow_versions (org_id, definition_id, version)
              values (${orgA}, ${definition.id}, 2)`,
          orgB,
        ),
      ).toBe(REFUSED);
    });

    it("removes everything with the organization", async () => {
      const { orgId } = await done("POST", "/api/organizations", {
        name: "Gamma",
        slug: "gamma",
      });
      await select("Owner", orgId);
      const teamId = (await done("POST", "/api/teams", { name: "Gammas" })).team
        .id;
      const { id: programmeId } = await done("POST", "/api/items/programmes", {
        name: "Gamma show",
      });
      await done("POST", "/api/workflows", {
        typeId: await newType(),
        programmeId,
        steps: [
          { type: "core/create", performer: { kind: "team", teamId } },
          {
            ...approve,
            performer: {
              kind: "person",
              userId: ids["Owner"],
              exceptions: [{ programmeId, userId: ids["Owner"] }],
            },
          },
        ],
      });
      await select("Owner", orgA);
      expect(Object.values(await rowsOf(orgId)).map((r) => r.length)).toEqual([
        1, 1, 2, 1,
      ]);
      expect(
        await as(
          "whole-organization",
          sql`delete from core.organization where org_id = ${orgId}`,
          orgId,
        ),
      ).toBe(1);
      for (const name of TABLES) {
        expect(
          await as(
            "whole-organization",
            sql`select 1 from ${table(name)}`,
            orgId,
          ),
        ).toBe(0);
      }
    });

    it("keeps a version, and who it names, after its author's account is deleted", async () => {
      await invite("Leaver", "admin");
      const { id } = await done(
        "POST",
        "/api/workflows",
        {
          typeId: await newType(),
          steps: [
            create,
            {
              ...shoot,
              performer: { kind: "person", userId: ids["Leaver"] },
            },
          ],
        },
        "Leaver",
      );
      const before = await versionRows(id, 1);
      await db().execute(
        sql`delete from auth."user" where id = ${ids["Leaver"]}`,
      );
      expect(await versionRows(id, 1)).toEqual({
        ...before,
        workflow_versions: [
          { ...(before["workflow_versions"]?.[0] as object), created_by: null },
        ],
      });
      // The definition says that the person has gone.
      const on = await call("Owner", "PUT", `/api/workflows/${id}/active`, {
        active: true,
      });
      expect(on.json().params.problems).toEqual([
        { step: 2, code: "person_not_member" },
      ]);
    });
  });
});
