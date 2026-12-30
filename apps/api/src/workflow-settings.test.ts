// How each item type uses its workflow in each workspace (#173): free,
// optional or required, read and set by the workspace's managers only; and
// which definition applies to an item.
import {
  type Cache,
  openSetup,
  syncMultiTenant,
  withOrgContext,
  workflowFor,
} from "@mediaapp/core/host";
import type { WorkflowMode, WorkflowTypeSetting } from "@mediaapp/shared";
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
const NOT_MEMBER = { code: "error.workspace.not_member", params: {} };
/** Permission denied: a policy refused the row. */
const REFUSED = "42501";
const steps = [{ type: "core/create", performer: { kind: "anyone" } }];

type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
type Actor = { userId: string } | "whole-organization";

describe("the workflow setting of an item type in a workspace", () => {
  let database: TestDatabase;
  let cache: Cache;
  let app: FastifyInstance;
  let orgA: string;
  let orgB: string;
  let news: string;
  let sport: string;
  const cookies: Record<string, string> = {};
  const ids: Record<string, string> = {};
  /** Main (0), Studio (1), Old (2, archived). */
  const workspaces: Record<string, string> = {};

  const db = () => database.client.db;
  const settingsOf = (number: number) =>
    `${BASE}/workspaces/${number}/workflow-settings`;
  const as = (name: string): Actor => ({ userId: ids[name] as string });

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

  /** Every stored setting of Alpha. */
  const stored = async () =>
    (
      await inOrg(orgA, "whole-organization", (tx) =>
        tx.execute(
          sql`select * from core.workflow_type_settings
               order by workspace_id, type_id`,
        ),
      )
    ).rows;

  const call = (
    who: string,
    method: Method,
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

  /** A definition of `typeId`, turned on. */
  const define = async (typeId: string, programmeId?: string) => {
    const { id } = await done("Owner", "POST", "/api/workflows", {
      typeId,
      steps,
      ...(programmeId ? { programmeId } : {}),
    });
    await turn(id, true);
    return id as string;
  };

  const set = (who: string, number: number, typeId: string, mode: string) =>
    call(who, "PUT", `${settingsOf(number)}/${typeId}`, { mode });

  const settingOf = async (number: number, typeId: string, who = "Owner") => {
    const { settings } = await done(who, "GET", settingsOf(number));
    return (settings as WorkflowTypeSetting[]).find(
      (setting) => setting.typeId === typeId,
    );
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

    // Everyone joins workspace 0, the only one so far.
    await invite("Admin", "admin");
    for (const name of ["Manager", "Contributor", "Nowhere"]) {
      await invite(name, "member");
    }
    const listed = await done("Owner", "GET", `${BASE}/workspaces`);
    workspaces["Main"] = listed.workspaces[0].id;
    for (const name of ["Studio", "Old"]) {
      workspaces[name] = (
        await done("Owner", "POST", `${BASE}/workspaces`, { name })
      ).id;
    }
    await done("Owner", "PATCH", `${BASE}/workspaces/2`, { archived: true });
    const { roles } = await done("Owner", "GET", `${BASE}/workspace-roles`);
    const role = (key: string) =>
      (roles as { id: string; key: string }[]).find((one) => one.key === key)
        ?.id;
    // Manager manages Studio and contributes to Main; Contributor is in
    // both without managing either; Nowhere is in no workspace.
    for (const [name, key] of [
      ["Manager", "manager"],
      ["Contributor", "contributor"],
    ] as const) {
      await done("Owner", "POST", `${BASE}/workspaces/1/members`, {
        userId: ids[name],
        roleId: role(key),
      });
    }
    await done(
      "Owner",
      "DELETE",
      `${BASE}/workspaces/0/members/${ids["Nowhere"]}`,
    );
    news = (
      await done("Owner", "POST", "/api/items/programmes", { name: "News" })
    ).id;
    sport = (
      await done("Owner", "POST", "/api/items/programmes", { name: "Sport" })
    ).id;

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

  describe("reading and setting it", () => {
    it("is free until a manager sets it, in their workspace only", async () => {
      const typeId = await newType();
      await define(typeId);
      const free = { typeId, mode: "free", available: true };
      expect(await settingOf(1, typeId, "Manager")).toEqual(free);

      for (const mode of ["optional", "required"] as const) {
        const response = await set("Manager", 1, typeId, mode);
        expect(response.json()).toEqual({ typeId, mode, available: true });
        expect(response.statusCode).toBe(200);
        expect((await settingOf(1, typeId, "Manager"))?.mode).toBe(mode);
      }
      expect(await settingOf(0, typeId)).toEqual(free);
      const [row] = (await stored()).filter((one) => one["type_id"] === typeId);
      expect(row).toMatchObject({
        workspace_id: workspaces["Studio"],
        updated_by: ids["Manager"],
      });

      expect((await set("Manager", 1, typeId, "free")).json()).toEqual(free);
      expect(
        (await stored()).filter((one) => one["type_id"] === typeId),
      ).toEqual([]);
    });

    it("lists every item type in order", async () => {
      const { entries } = await done("Owner", "GET", "/api/items/types");
      const { settings } = await done("Manager", "GET", settingsOf(1));
      expect(
        (settings as WorkflowTypeSetting[]).map(({ typeId }) => typeId),
      ).toEqual((entries as { id: string }[]).map(({ id }) => id));
    });

    it("lets owners and admins set it in every workspace", async () => {
      const typeId = await newType();
      await define(typeId);
      for (const who of ["Owner", "Admin"]) {
        for (const number of [0, 1, 2]) {
          expect((await set(who, number, typeId, "optional")).statusCode).toBe(
            200,
          );
        }
      }
    });

    it("is optional or required only while the type's own definition is on", async () => {
      const typeId = await newType();
      const refused = {
        code: "error.workflow.type_off",
        params: { id: typeId },
      };
      const refusals = async () => {
        for (const mode of ["optional", "required"]) {
          const response = await set("Manager", 1, typeId, mode);
          expect(response.json()).toEqual(refused);
          expect(response.statusCode).toBe(409);
        }
      };
      await refusals();
      // A programme's own definition is not the type's.
      await define(typeId, news);
      await refusals();
      const own = await define(typeId);
      expect((await set("Manager", 1, typeId, "required")).statusCode).toBe(
        200,
      );

      // Turned off, the setting is kept without effect, and can be cleared.
      await turn(own, false);
      expect(await settingOf(1, typeId)).toEqual({
        typeId,
        mode: "required",
        available: false,
      });
      await refusals();
      expect((await set("Manager", 1, typeId, "free")).statusCode).toBe(200);
      expect((await settingOf(1, typeId))?.mode).toBe("free");
    });

    it("refuses an item type that does not exist, and an unknown mode", async () => {
      const typeId = "00000000-0000-4000-8000-000000000000";
      const response = await set("Manager", 1, typeId, "free");
      expect(response.json()).toEqual({
        code: "error.item_type.not_found",
        params: { id: typeId },
      });
      expect(response.statusCode).toBe(404);
      expect(
        (await set("Manager", 1, await newType(), "always")).statusCode,
      ).toBe(400);
    });
  });

  describe("the workspace's history", () => {
    const historyOf = async (who: string, number: number) =>
      (await done(who, "GET", `${BASE}/workspaces/${number}/history`))
        .entries as Record<string, unknown>[];
    const changed = (typeId: string, from: WorkflowMode, to: WorkflowMode) => ({
      action: "workflow.mode_changed",
      typeId,
      from,
      to,
    });

    it("has each change, with who made it, from what and to what", async () => {
      const typeId = await newType();
      await define(typeId);
      const main = await historyOf("Owner", 0);
      await set("Manager", 1, typeId, "optional");
      await set("Owner", 1, typeId, "required");
      await set("Manager", 1, typeId, "free");
      const entries = (await historyOf("Manager", 1)).slice(0, 3);
      expect(entries).toMatchObject([
        {
          actorId: ids["Manager"],
          change: changed(typeId, "required", "free"),
        },
        {
          actorId: ids["Owner"],
          change: changed(typeId, "optional", "required"),
        },
        {
          actorId: ids["Manager"],
          change: changed(typeId, "free", "optional"),
        },
      ]);
      for (const entry of entries) {
        expect(entry).toMatchObject({
          subjectType: "workspace",
          subjectId: workspaces["Studio"],
          workspaceNumber: 1,
        });
      }
      // It is Studio's alone.
      expect(await historyOf("Owner", 0)).toEqual(main);
    });

    it("has nothing of a mode that was set already, or of a refused change", async () => {
      const typeId = await newType();
      const before = await historyOf("Owner", 1);
      await set("Manager", 1, typeId, "free");
      expect((await set("Manager", 1, typeId, "required")).statusCode).toBe(
        409,
      );
      await define(typeId);
      expect((await set("Contributor", 1, typeId, "free")).statusCode).toBe(
        403,
      );
      expect(await historyOf("Owner", 1)).toEqual(before);
      await set("Manager", 1, typeId, "required");
      await set("Manager", 1, typeId, "required");
      expect(await historyOf("Owner", 1)).toHaveLength(before.length + 1);
    });

    it("names what each of two changes at the same moment replaced", async () => {
      const typeId = await newType();
      await define(typeId);
      await Promise.all([
        set("Manager", 1, typeId, "optional"),
        set("Owner", 1, typeId, "required"),
      ]);
      const [last, first] = (await historyOf("Owner", 1)).map(
        ({ change }) => change as { from: string; to: string },
      );
      expect(first?.from).toBe("free");
      expect(last?.from).toBe(first?.to);
      expect((await settingOf(1, typeId))?.mode).toBe(last?.to);
    });
  });

  describe("who may use it", () => {
    let typeId: string;
    beforeAll(async () => {
      typeId = await newType();
      await define(typeId);
      for (const number of [0, 1]) {
        expect(
          (await set("Owner", number, typeId, "optional")).statusCode,
        ).toBe(200);
      }
    });

    it("refuses everyone who does not manage the workspace, the same way", async () => {
      const before = await stored();
      for (const [who, number] of [
        // A manager of Studio: in Main, which they are in, in an archived
        // workspace and in one that does not exist.
        ["Manager", 0],
        ["Manager", 2],
        ["Manager", 9],
        ["Contributor", 0],
        ["Contributor", 1],
        ["Nowhere", 0],
        ["Nowhere", 1],
        // An owner, of another organization, which has no workspace 1.
        ["Outsider", 1],
      ] as const) {
        for (const response of [
          await call(who, "GET", settingsOf(number)),
          await set(who, number, typeId, "required"),
          await set(who, number, typeId, "free"),
        ]) {
          expect(response.json()).toEqual(NOT_MEMBER);
          expect(response.statusCode).toBe(403);
        }
      }
      expect(await stored()).toEqual(before);
    });

    it("shows another organization its own types only, and changes nothing here", async () => {
      const before = await stored();
      expect(await settingOf(0, typeId, "Outsider")).toBeUndefined();
      for (const mode of ["free", "required"]) {
        expect((await set("Outsider", 0, typeId, mode)).statusCode).toBe(404);
      }
      expect(await stored()).toEqual(before);
    });

    it("refuses a request without a session, or from another origin", async () => {
      expect((await call("Nobody", "GET", settingsOf(0))).statusCode).toBe(401);
      const foreign = await app.inject({
        method: "PUT",
        url: `${settingsOf(0)}/${typeId}`,
        headers: {
          origin: "https://elsewhere.example",
          cookie: cookies["Owner"] ?? "",
        },
        payload: { mode: "free" },
      });
      expect(foreign.statusCode).toBe(403);
    });

    it("is kept by the database too", async () => {
      const before = await stored();
      const all = sql`select 1 from core.workflow_type_settings where type_id = ${typeId}`;
      const change = sql`update core.workflow_type_settings set mode = 'required' where workspace_id = ${workspaces["Main"]}`;
      const remove = sql`delete from core.workflow_type_settings where workspace_id = ${workspaces["Main"]}`;
      const move = sql`update core.workflow_type_settings set workspace_id = ${workspaces["Main"]} where type_id = ${typeId}`;
      const other = await newType();
      const add = sql`insert into core.workflow_type_settings (org_id, workspace_id, type_id, mode)
                      values (${orgA}, ${workspaces["Main"]}, ${other}, 'required')`;
      // What each sees: the manager the row of Studio, the others none.
      for (const [orgId, actor, seen] of [
        [orgA, as("Manager"), 1],
        [orgA, as("Contributor"), 0],
        [orgA, as("Nowhere"), 0],
        [orgB, as("Outsider"), 0],
        [orgB, "whole-organization", 0],
      ] as const) {
        expect(await run(orgId, actor, all)).toBe(seen);
        expect(await run(orgId, actor, change)).toBe(0);
        expect(await run(orgId, actor, remove)).toBe(0);
        expect(await run(orgId, actor, add)).toBe(REFUSED);
      }
      expect(await run(orgA, as("Manager"), move)).toBe(REFUSED);
      expect(await stored()).toEqual(before);
    });

    it("goes with the organization", async () => {
      const { orgId } = await done("Owner", "POST", "/api/organizations", {
        name: "Gamma",
        slug: "gamma",
      });
      await done("Owner", "POST", "/api/session/organization", { orgId });
      const gamma = await newType();
      await define(gamma);
      expect((await set("Owner", 0, gamma, "required")).statusCode).toBe(200);
      await done("Owner", "POST", "/api/session/organization", { orgId: orgA });
      expect(
        await run(
          orgId,
          "whole-organization",
          sql`delete from core.organization where org_id = ${orgId}`,
        ),
      ).toBe(1);
      expect(
        await run(
          orgId,
          "whole-organization",
          sql`select 1 from core.workflow_type_settings`,
        ),
      ).toBe(0);
    });
  });

  describe("which definition applies to an item", () => {
    type State = "none" | "off" | "on";
    type Answer = "free" | "own, optional" | "own, required" | "programme";

    /**
     * The type's own definition, its definition in News, the setting in
     * workspace 0, and what applies to an item there in News and in no
     * programme. A programme's own definition is always required.
     */
    const cases: [State, State, WorkflowMode, Answer, Answer][] = [
      ["none", "none", "free", "free", "free"],
      ["none", "off", "free", "free", "free"],
      ["none", "on", "free", "programme", "free"],
      ["off", "none", "free", "free", "free"],
      ["off", "none", "optional", "free", "free"],
      ["off", "none", "required", "free", "free"],
      ["off", "off", "required", "free", "free"],
      ["off", "on", "free", "programme", "free"],
      ["off", "on", "required", "programme", "free"],
      ["on", "none", "free", "free", "free"],
      ["on", "none", "optional", "own, optional", "own, optional"],
      ["on", "none", "required", "own, required", "own, required"],
      ["on", "off", "free", "free", "free"],
      ["on", "off", "optional", "own, optional", "own, optional"],
      ["on", "off", "required", "own, required", "own, required"],
      ["on", "on", "free", "programme", "free"],
      ["on", "on", "optional", "programme", "own, optional"],
      ["on", "on", "required", "programme", "own, required"],
    ];

    /** Asked by someone who belongs to no workspace, unless named. */
    const applies = (
      subject: {
        typeId: string | null;
        programmeId?: string;
        workspaceId?: string;
      },
      actor: Actor = as("Nowhere"),
      orgId = orgA,
    ) =>
      inOrg(orgId, actor, (tx) =>
        workflowFor(tx, orgId, {
          programmeId: null,
          workspaceId: workspaces["Main"] as string,
          ...subject,
        }),
      );

    for (const [own, inNews, mode, withNews, without] of cases) {
      it(`own ${own}, programme's ${inNews}, ${mode}: ${withNews} in the programme, ${without} outside it`, async () => {
        const typeId = await newType();
        const ownId = own === "none" ? undefined : await define(typeId);
        if (mode !== "free") {
          expect((await set("Owner", 0, typeId, mode)).statusCode).toBe(200);
        }
        if (ownId && own === "off") await turn(ownId, false);
        const newsId =
          inNews === "none" ? undefined : await define(typeId, news);
        if (newsId && inNews === "off") await turn(newsId, false);

        const expected = {
          free: undefined,
          "own, optional": { definitionId: ownId, version: 1, required: false },
          "own, required": { definitionId: ownId, version: 1, required: true },
          programme: { definitionId: newsId, version: 1, required: true },
        };
        expect(await applies({ typeId, programmeId: news })).toEqual(
          expected[withNews],
        );
        expect(await applies({ typeId })).toEqual(expected[without]);
        // Another programme's items are as those in none.
        expect(await applies({ typeId, programmeId: sport })).toEqual(
          expected[without],
        );
      });
    }

    it("follows the item's workspace, and the last version saved", async () => {
      const typeId = await newType();
      const definitionId = await define(typeId);
      await set("Owner", 1, typeId, "required");
      const studio = { typeId, workspaceId: workspaces["Studio"] as string };
      expect(await applies({ typeId })).toBeUndefined();
      expect(await applies(studio)).toEqual({
        definitionId,
        version: 1,
        required: true,
      });
      await done("Owner", "PUT", `/api/workflows/${definitionId}`, { steps });
      expect((await applies(studio))?.version).toBe(2);
    });

    it("leaves an item without a type free", async () => {
      expect(await applies({ typeId: null, programmeId: news })).toBe(
        undefined,
      );
    });

    it("gives the same answer to everyone, and shows no setting with it", async () => {
      const typeId = await newType();
      const definitionId = await define(typeId);
      await set("Owner", 0, typeId, "optional");
      const answer = { definitionId, version: 1, required: false };
      for (const actor of [
        as("Owner"),
        as("Manager"),
        as("Contributor"),
        "whole-organization",
      ] as const) {
        expect(await applies({ typeId }, actor)).toEqual(answer);
      }
      // The rest of the transaction still acts for the person only.
      const after = await inOrg(orgA, as("Nowhere"), async (tx) => {
        expect(
          await workflowFor(tx, orgA, {
            typeId,
            programmeId: null,
            workspaceId: workspaces["Main"] as string,
          }),
        ).toEqual(answer);
        const { rows } = await tx.execute(
          sql`select coalesce(current_setting('app.whole_org', true), '') as whole,
                     (select count(*)::int from core.workflow_type_settings) as settings`,
        );
        return rows;
      });
      expect(after).toEqual([{ whole: "", settings: 0 }]);
    });

    it("finds nothing of another organization", async () => {
      const typeId = await newType();
      await define(typeId);
      await set("Owner", 0, typeId, "required");
      for (const actor of [as("Outsider"), "whole-organization"] as const) {
        expect(await applies({ typeId }, actor, orgB)).toBeUndefined();
        expect(
          (
            await inOrg(orgB, actor, (tx) =>
              tx.execute(
                sql`select core.workflow_type_mode(${workspaces["Main"]}::uuid, ${typeId}::uuid) as mode`,
              ),
            )
          ).rows,
        ).toEqual([{ mode: null }]);
      }
    });
  });
});
