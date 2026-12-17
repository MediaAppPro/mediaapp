// The proof of speed for `core.item_visible()` in the item policies (#105,
// section 4, PR 7), on 100,000 items of one organization:
//
// - With the function in the policy, the item list and a count of every
//   item run exactly the plan they run with the organization test alone,
//   the policy on main before the function existed, and take no longer.
// - Nothing in the item policies runs once per row: no function call, no
//   subquery. When restricted mode (#107) gives the function a body that
//   compares the home workspace with what `core.item_scope()` reads from
//   the workspace tables, that read is one InitPlan, run once per
//   statement.
import { randomUUID } from "node:crypto";
import { syncMultiTenant } from "@mediaapp/core/host";
import type { PoolClient } from "pg";
import { type TestDatabase, createTestDatabase } from "./testing.ts";

const ITEMS = 100_000;
/** Items in a workspace the member does not belong to. */
const ELSEWHERE = 1_000;
/** History rows of items in each workspace of Alpha. */
const HISTORY = 10;
/** Runs of each query whose median is compared. */
const RUNS = 15;

const ORG_TEST = `org_id = nullif(current_setting('app.org_id', true), '')::uuid`;
/** The policy of `core.items` on main, before `core.item_visible()`. */
const MAIN_POLICY = `alter policy items_current on core.items using (${ORG_TEST})`;
/**
 * Bodies of the kind restricted mode gives the two functions: the scope
 * reads the workspaces the transaction can open, and an item is visible
 * when its home workspace is one of them.
 */
const RESTRICTED_BODIES = [
  `create or replace function core.item_scope() returns uuid[]
    language sql stable parallel unsafe
    as $$ select core.visible_workspaces() $$`,
  `create or replace function core.item_visible(item_id uuid, workspace_id uuid, scope uuid[])
    returns boolean language sql stable parallel safe
    as $$ select workspace_id = any (scope) $$`,
];

/** The list as `items.list` asks for its first page, and a count of all. */
const LIST = `select * from core.items
  where org_id = $1 and trashed_at is null
  order by updated_at desc, id desc limit 51`;
const COUNT = `select count(*) from core.items where org_id = $1`;

interface PlanNode {
  "Node Type": string;
  "Subplan Name"?: string;
  "Parent Relationship"?: string;
  Filter?: string;
  "Actual Loops"?: number;
  "Actual Rows"?: number;
  Plans?: PlanNode[];
  [key: string]: unknown;
}

interface Explained {
  Plan: PlanNode;
  "Execution Time"?: number;
}

function nodes(plan: PlanNode): PlanNode[] {
  return [plan, ...(plan.Plans ?? []).flatMap(nodes)];
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? Number.NaN;
}

describe("item visibility in the item policies", () => {
  let database: TestDatabase;
  let client: PoolClient;
  const orgA = randomUUID();
  const orgB = randomUUID();
  const member = randomUUID();
  const main = randomUUID();
  const studio = randomUUID();

  /** Runs `work` in a transaction of Alpha as the member, then rolls back. */
  async function asMember<T>(work: () => Promise<T>): Promise<T> {
    await client.query("begin");
    try {
      await client.query(
        "select set_config('app.org_id', $1, true), set_config('app.user_id', $2, true)",
        [orgA, member],
      );
      return await work();
    } finally {
      await client.query("rollback");
    }
  }

  async function explain(
    query: string,
    analyze: boolean,
    params: unknown[] = [orgA],
  ): Promise<Explained> {
    const { rows } = await client.query<{ "QUERY PLAN": Explained[] }>(
      `explain (format json${analyze ? ", analyze, buffers off" : ""}) ${query}`,
      params,
    );
    const [explained] = rows[0]?.["QUERY PLAN"] ?? [];
    if (!explained) throw new Error("No plan.");
    return explained;
  }

  /** The plan, without running it, with the policy on main or this one. */
  const planWith = (policy: "main" | "current", query: string) =>
    asMember(async () => {
      if (policy === "main") await client.query(MAIN_POLICY);
      return (await explain(query, false)).Plan;
    });

  /** The median execution time, in milliseconds. */
  const timeWith = (policy: "main" | "current", query: string) =>
    asMember(async () => {
      if (policy === "main") await client.query(MAIN_POLICY);
      const times: number[] = [];
      for (let run = 0; run < RUNS; run += 1) {
        times.push((await explain(query, true))["Execution Time"] ?? 0);
      }
      return median(times);
    });

  beforeAll(async () => {
    database = await createTestDatabase();
    await syncMultiTenant(database.client.db, true);
    client = await database.client.pool.connect();
    // Writing 100,000 items can take longer than the pool's transaction
    // guard on a busy machine; this connection is the test's own.
    await client.query("set transaction_timeout = 0");
    // Two organizations, written as core writes them, acting for the whole
    // organization. Alpha has workspace 0, where the member belongs and
    // 100,000 items live, and Studio, with items the member cannot see in
    // restricted mode. Beta has items of its own.
    await client.query(
      `insert into auth.user (id, name, email, email_verified)
       values ($1, 'Member', 'member@example.com', true)`,
      [member],
    );
    for (const [orgId, slug] of [
      [orgA, "alpha"],
      [orgB, "beta"],
    ] as const) {
      await client.query("begin");
      await client.query(
        "select set_config('app.org_id', $1, true), set_config('app.whole_org', 'on', true)",
        [orgId],
      );
      await client.query(
        "insert into core.organization (org_id, slug, name) values ($1, $2, $2)",
        [orgId, slug],
      );
      const first = orgId === orgA ? main : randomUUID();
      await client.query(
        `insert into core.workspaces (org_id, id, key, number) values ($1, $2, 'default', 0)`,
        [orgId, first],
      );
      await client.query(
        `insert into core.items (org_id, title, workspace_id, created_at, updated_at)
         select $1, 'Item ' || n, $2, now() - n * interval '1 second', now() - n * interval '1 second'
           from generate_series(1, $3::int) n`,
        [orgId, first, orgId === orgA ? ITEMS : ELSEWHERE],
      );
      if (orgId === orgA) {
        await client.query(
          `insert into core.workspaces (org_id, id, name, name_key, number) values ($1, $2, 'Studio', 'studio', 1)`,
          [orgId, studio],
        );
        await client.query(
          `insert into core.items (org_id, title, workspace_id)
           select $1, 'Studio ' || n, $2 from generate_series(1, $3::int) n`,
          [orgId, studio, ELSEWHERE],
        );
        await client.query(
          "insert into core.membership (org_id, user_id, role) values ($1, $2, 'member')",
          [orgId, member],
        );
        const { rows } = await client.query<{ id: string }>(
          `insert into core.workspace_roles (org_id, key) values ($1, 'contributor') returning id`,
          [orgId],
        );
        await client.query(
          `insert into core.workspace_members (org_id, workspace_id, user_id, role_id) values ($1, $2, $3, $4)`,
          [orgId, main, member, rows[0]?.id],
        );
        // A history row for some items of each workspace.
        await client.query(
          `insert into core.item_history (org_id, item_id, workspace_id, changes)
           select org_id, id, workspace_id, '{}'::jsonb
             from (select *, row_number() over (partition by workspace_id) as n
                     from core.items where org_id = $1) numbered
            where n <= $2`,
          [orgId, HISTORY],
        );
      }
      await client.query("commit");
    }
    await client.query("analyze core.items");
  }, 120_000);

  afterAll(async () => {
    await client?.query("reset transaction_timeout");
    client?.release();
    await database?.drop();
  });

  it("runs the item list and a full count with the same plan as without the function", async () => {
    for (const query of [LIST, COUNT]) {
      const current = await planWith("current", query);
      expect(current).toEqual(await planWith("main", query));
      // Nothing of the function is left in the plan: no call, no subquery.
      const text = JSON.stringify(current);
      expect(text).not.toMatch(/item_visible|item_scope|visible_workspaces/);
      expect(nodes(current).filter((node) => node["Subplan Name"])).toEqual([]);
    }
    // The member sees every item of Alpha, and none of Beta.
    const counted = await asMember(() => client.query(COUNT, [orgA]));
    expect(Number(counted.rows[0]?.count)).toBe(ITEMS + ELSEWHERE);
    const other = await asMember(() => client.query(COUNT, [orgB]));
    expect(Number(other.rows[0]?.count)).toBe(0);
  }, 60_000);

  it("is no slower than without the function", async () => {
    for (const query of [LIST, COUNT]) {
      const before = await timeWith("main", query);
      const after = await timeWith("current", query);
      // The plans are the same; the margin only absorbs a busy machine.
      expect(after).toBeLessThanOrEqual(before * 1.5 + 2);
    }
  }, 120_000);

  it("reads what restricted mode needs once per statement, never once per row", async () => {
    const plan = await asMember(async () => {
      for (const body of RESTRICTED_BODIES) await client.query(body);
      const explained = await explain(COUNT, true);
      const { rows } = await client.query(COUNT, [orgA]);
      // Only the items of the workspace the member belongs to.
      expect(Number(rows[0]?.count)).toBe(ITEMS);
      return explained.Plan;
    });
    const all = nodes(plan);
    const subplans = all.filter((node) => node["Subplan Name"]);
    expect(subplans).toHaveLength(1);
    expect(subplans[0]?.["Subplan Name"]).toMatch(/^InitPlan/);
    expect(subplans[0]?.["Actual Loops"]).toBe(1);
    const filters = all.flatMap((node) => (node.Filter ? [node.Filter] : []));
    // PostgreSQL 18 names the InitPlan's value; 17 calls it $0.
    expect(filters.join(" ")).toMatch(/workspace_id = ANY \((\(InitPlan|\$)/);
    expect(filters.join(" ")).not.toMatch(/item_visible|item_scope/);

    // The history policy has the same shape: today nothing of it is left,
    // and with the restricted bodies a history row is decided as its item,
    // with the one InitPlan, without reading the item per row.
    const HISTORY_COUNT =
      "select count(*) from core.item_history where org_id = $1";
    const today = await asMember(async () => {
      const { rows } = await client.query(HISTORY_COUNT, [orgA]);
      expect(Number(rows[0]?.count)).toBe(2 * HISTORY);
      return (await explain(HISTORY_COUNT, false)).Plan;
    });
    expect(JSON.stringify(today)).not.toMatch(/item_visible|item_scope/);
    expect(nodes(today).filter((node) => node["Subplan Name"])).toEqual([]);
    const restricted = await asMember(async () => {
      for (const body of RESTRICTED_BODIES) await client.query(body);
      const { rows } = await client.query(HISTORY_COUNT, [orgA]);
      expect(Number(rows[0]?.count)).toBe(HISTORY);
      return (await explain(HISTORY_COUNT, true)).Plan;
    });
    const historySubplans = nodes(restricted).filter(
      (node) => node["Subplan Name"],
    );
    expect(historySubplans).toHaveLength(1);
    expect(historySubplans[0]?.["Subplan Name"]).toMatch(/^InitPlan/);
    expect(historySubplans[0]?.["Actual Loops"]).toBe(1);
  }, 60_000);
});
