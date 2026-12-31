// Someone leaves the organization or a team, or a team is archived, while very
// many workflows wait for that team (#195). Whatever PostgreSQL's statistics
// say about the tables, the change ends well within the time limit of a
// transaction, and the managers are asked about each step nobody can do.
import { randomUUID } from "node:crypto";
import {
  type Cache,
  defineModule,
  defineWorkflowStep,
  openSetup,
  setModuleEnabled,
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
} from "./testing.ts";

/** More than one statement can write: PostgreSQL takes 65,535 parameters. */
const WORKFLOWS = 13_200;

/** What PostgreSQL knows about the tables once the workflows are there. */
const STATISTICS = {
  none: undefined,
  // As autovacuum leaves them: it passes over a table as small as the
  // definitions' steps.
  lagging:
    "analyze core.workflow_run_steps, core.workflow_runs, core.items, core.team, core.membership",
};

const studio = defineModule({
  id: "studio",
  workflowSteps: [
    defineWorkflowStep({
      id: "edit",
      name: "studio.steps.edit",
      performedBy: "person",
      outcomes: ["done"],
    }),
  ],
});

for (const [name, statement] of Object.entries(STATISTICS)) {
  describe(`people who leave ${WORKFLOWS} workflows, with ${name} statistics`, () => {
    let database: TestDatabase;
    let cache: Cache;
    let app: FastifyInstance;
    let cookie: string;
    let orgId: string;
    let team: string;
    const people = [randomUUID(), randomUUID(), randomUUID()] as const;

    /** A request of the owner that must succeed, and its answer. */
    const done = async (
      method: "POST" | "PUT" | "PATCH" | "DELETE",
      url: string,
      payload?: Record<string, unknown>,
    ) => {
      const response = await app.inject({
        method,
        url,
        headers: { origin: TEST_ORIGIN, cookie },
        ...(payload === undefined ? {} : { payload }),
      });
      expect(response.body).not.toContain('"code"');
      expect(response.statusCode).toBeLessThan(300);
      return response.body === "" ? undefined : response.json();
    };

    const run = (statement: ReturnType<typeof sql>) =>
      withOrgContext(database.client.db, orgId, async (tx) => {
        await tx.execute(sql`select set_config('app.whole_org', 'on', true)`);
        return (await tx.execute(statement)).rows;
      });

    /** How many steps the managers were asked about since last asked. */
    const asked = async () => {
      const rows = await run(
        sql`delete from core.outbox
             where body->'data'->>'type' = 'core.workflow_needs_manager'
            returning body->'data'->>'groupKey' as item`,
      );
      return new Set(rows.map(({ item }) => item)).size;
    };

    beforeAll(async () => {
      database = await createTestDatabase();
      cache = await createTestCache();
      const { db } = database.client;
      app = buildTestApp(database.client, cache, {}, {}, [studio]);
      const setup = await app.inject({
        method: "POST",
        url: "/api/setup",
        headers: { origin: TEST_ORIGIN },
        payload: {
          token: await openSetup(db),
          email: "owner@example.com",
          name: "Owner",
          password: "correct horse battery",
          organization: { name: "Alpha", slug: "alpha" },
        },
      });
      expect(setup.statusCode).toBe(201);
      cookie = cookiesFrom(setup.headers["set-cookie"]);
      orgId = setup.json().orgId;
      await setModuleEnabled({ db, cache }, app.modules, orgId, "studio", true);
      for (const id of people) {
        await run(
          sql`insert into auth."user" (id, name, email, email_verified)
              values (${id}, 'Member', ${`${id}@example.com`}, true)`,
        );
        await run(
          sql`insert into core.membership (org_id, user_id, role)
              values (${orgId}, ${id}, 'member')`,
        );
      }
      team = (await done("POST", "/api/teams", { name: "Crew" })).team.id;
      await done("POST", `/api/teams/${team}/members`, { userIds: people });
      const { id: typeId } = await done("POST", "/api/items/types", {
        name: "Report",
      });
      const { id: definitionId } = await done("POST", "/api/workflows", {
        typeId,
        steps: [
          { type: "core/create", performer: { kind: "anyone" } },
          { type: "studio/edit", performer: { kind: "team", teamId: team } },
        ],
      });
      await done("PUT", `/api/workflows/${definitionId}/active`, {
        active: true,
      });
      await run(
        sql`insert into core.items (org_id, title, type_id, workspace_id)
            select ${orgId}, 'Item ' || n, ${typeId}, w.id
              from core.workspaces w, generate_series(1, ${WORKFLOWS}::int) n
             where w.org_id = ${orgId} and w.number = 0`,
      );
      await run(
        sql`insert into core.workflow_runs
              (id, org_id, item_id, definition_id, version, state, position)
            select gen_random_uuid(), org_id, id, ${definitionId}, 1, 'running', 2
              from core.items where type_id = ${typeId}`,
      );
      await run(
        sql`insert into core.workflow_run_steps
              (org_id, run_id, item_id, position, state)
            select org_id, id, item_id, 2, 'waiting' from core.workflow_runs`,
      );
      if (statement) await database.client.pool.query(statement);
    }, 60_000);

    afterAll(async () => {
      await app?.close();
      cache?.disconnect();
      await database?.drop();
    });

    it("removes a member", async () => {
      await done("DELETE", `/api/organizations/current/members/${people[0]}`);
      expect(await asked()).toBe(0);
    }, 30_000);

    it("lets someone leave a team", async () => {
      await done("DELETE", `/api/teams/${team}/members/${people[1]}`);
      expect(await asked()).toBe(0);
    }, 30_000);

    it("archives a team, and asks the managers about each step", async () => {
      await done("PATCH", `/api/teams/${team}`, { archived: true });
      expect(await asked()).toBe(WORKFLOWS);
    }, 30_000);
  });
}
