// Workspaces in core (#105, PR 2): workspace 0 and its protection, numbers
// that are never given twice, direct membership, the access history, and
// Row-Level Security by organization and by workspace.
import { randomUUID } from "node:crypto";
import {
  type Cache,
  MAIN_WORKSPACE_KEY,
  STARTING_WORKSPACE_ROLES,
  acceptInvitation,
  asWholeOrganization,
  changeMemberRole,
  createInvitation,
  createOrganization,
  createWorkspace,
  removeMember,
  syncMultiTenant,
  withOrgContext,
} from "@mediaapp/core/host";
import { sql } from "drizzle-orm";
import {
  type TestDatabase,
  createTestCache,
  createTestDatabase,
} from "./testing.ts";

interface WorkspaceRow extends Record<string, unknown> {
  id: string;
  number: number;
  key: string | null;
  archived_at: Date | null;
}

/** A node of `EXPLAIN (FORMAT JSON)`. */
interface PlanNode {
  "Node Type": string;
  "Subplan Name"?: string;
  "Actual Loops"?: number;
  Output?: string[];
  Filter?: string;
  Plans?: PlanNode[];
}

function planNodes(node: PlanNode): PlanNode[] {
  return [node, ...(node.Plans ?? []).flatMap(planNodes)];
}

interface HistoryRow extends Record<string, unknown> {
  actor_id: string | null;
  subject_type: string;
  subject_id: string;
  change: Record<string, unknown>;
}

/** The constraint a rejected query broke, looking through wrappers. */
function constraintOf(error: unknown): string | undefined {
  let current: unknown = error;
  while (current && typeof current === "object") {
    const { constraint, cause } = current as {
      constraint?: unknown;
      cause?: unknown;
    };
    if (typeof constraint === "string") return constraint;
    current = cause;
  }
  return undefined;
}

describe("workspaces", () => {
  let database: TestDatabase;
  let cache: Cache;
  let slugs = 0;

  const db = () => database.client.db;

  const addUser = async (name: string): Promise<string> => {
    const id = randomUUID();
    await db().execute(
      sql`insert into auth.user (id, name, email, email_verified) values (${id}, ${name}, ${`${id}@example.com`}, true)`,
    );
    return id;
  };

  const newOrganization = async (ownerId: string): Promise<string> => {
    slugs += 1;
    return createOrganization(db(), true, ownerId, {
      name: `Organization ${slugs}`,
      slug: `organization-${slugs}`,
    });
  };

  /**
   * Runs `query` in the organization's context: acting for the whole
   * organization, as core and jobs do (the default), for one user, or with
   * nothing but the organization set.
   */
  const inOrg = <T extends Record<string, unknown>>(
    orgId: string,
    query: ReturnType<typeof sql>,
    as: { userId: string } | "whole" | "org-only" = "whole",
  ) =>
    withOrgContext(db(), orgId, async (tx) => {
      if (as === "whole") {
        await tx.execute(sql`select set_config('app.whole_org', 'on', true)`);
      } else if (as !== "org-only") {
        await tx.execute(
          sql`select set_config('app.user_id', ${as.userId}, true)`,
        );
      }
      return (await tx.execute<T>(query)).rows;
    });

  const workspacesOf = (orgId: string) =>
    inOrg<WorkspaceRow>(
      orgId,
      sql`select id, number, key, archived_at from core.workspaces where org_id = ${orgId} order by number`,
    );

  const membersOf = (orgId: string) =>
    inOrg<{ workspace_id: string; user_id: string; role: string }>(
      orgId,
      sql`select m.workspace_id, m.user_id, r.key as role
            from core.workspace_members m
            join core.workspace_roles r on r.org_id = m.org_id and r.id = m.role_id
           where m.org_id = ${orgId}
           order by m.created_at, m.user_id`,
    );

  const historyOf = (orgId: string) =>
    inOrg<HistoryRow>(
      orgId,
      sql`select actor_id, subject_type, subject_id, change from core.access_history where org_id = ${orgId} order by at, id`,
    );

  const rejection = async (work: Promise<unknown>): Promise<string> => {
    try {
      await work;
    } catch (error) {
      return constraintOf(error) ?? String(error);
    }
    throw new Error("Expected the query to be refused.");
  };

  beforeAll(async () => {
    database = await createTestDatabase();
    cache = await createTestCache();
    await syncMultiTenant(db(), true);
  });

  afterAll(async () => {
    cache.disconnect();
    await database.drop();
  });

  describe("creating an organization", () => {
    it("creates workspace 0 and the starting roles, and adds the creator as contributor", async () => {
      const owner = await addUser("Owner");
      const orgId = await newOrganization(owner);

      const [main, ...others] = await workspacesOf(orgId);
      expect(others).toEqual([]);
      expect(main).toMatchObject({
        number: 0,
        key: MAIN_WORKSPACE_KEY,
        archived_at: null,
      });

      const roles = await inOrg<{ key: string }>(
        orgId,
        sql`select key from core.workspace_roles where org_id = ${orgId} order by position`,
      );
      expect(roles.map((row) => row.key)).toEqual([
        ...STARTING_WORKSPACE_ROLES,
      ]);

      expect(await membersOf(orgId)).toEqual([
        { workspace_id: main?.id, user_id: owner, role: "contributor" },
      ]);

      const [counter] = await inOrg<{ next: number }>(
        orgId,
        sql`select next_workspace_number as next from core.organization where org_id = ${orgId}`,
      );
      expect(counter?.next).toBe(1);
    });

    it("records the creator joining workspace 0 in the access history", async () => {
      const owner = await addUser("Owner");
      const orgId = await newOrganization(owner);
      const [main] = await workspacesOf(orgId);
      // The starting roles' default permissions are recorded too, under
      // the roles (role-permissions.test.ts).
      const history = (await historyOf(orgId)).filter(
        (row) => row.subject_type === "workspace",
      );
      expect(history).toHaveLength(1);
      expect(history[0]).toMatchObject({
        actor_id: owner,
        subject_type: "workspace",
        subject_id: main?.id,
        change: { action: "member.added", userId: owner },
      });
    });
  });

  describe("numbers", () => {
    it("gives workspaces created at the same moment different numbers", async () => {
      const orgId = await newOrganization(await addUser("Owner"));
      const created = await Promise.all(
        [1, 2, 3, 4, 5].map((n) => createWorkspace(db(), orgId, `Desk ${n}`)),
      );
      expect(created.map((row) => row.number).sort()).toEqual([1, 2, 3, 4, 5]);
      const rows = await workspacesOf(orgId);
      expect(rows.map((row) => row.number)).toEqual([0, 1, 2, 3, 4, 5]);
    });

    it("never gives an archived workspace's number again", async () => {
      const orgId = await newOrganization(await addUser("Owner"));
      const first = await createWorkspace(db(), orgId, "Channel");
      expect(first.number).toBe(1);
      await inOrg(
        orgId,
        sql`update core.workspaces set archived_at = now() where org_id = ${orgId} and id = ${first.id}`,
      );
      const second = await createWorkspace(db(), orgId, "Social");
      expect(second.number).toBe(2);

      // Not even once the highest-numbered workspace is gone.
      await inOrg(
        orgId,
        sql`delete from core.workspaces where org_id = ${orgId} and id = ${second.id}`,
      );
      const third = await createWorkspace(db(), orgId, "Studio");
      expect(third.number).toBe(3);
    });

    it("never changes a workspace's number", async () => {
      const orgId = await newOrganization(await addUser("Owner"));
      const desk = await createWorkspace(db(), orgId, "Desk");
      expect(
        await rejection(
          inOrg(
            orgId,
            sql`update core.workspaces set number = 7 where org_id = ${orgId} and id = ${desk.id}`,
          ),
        ),
      ).toBe("workspaces_number_fixed");
    });
  });

  describe("workspace 0", () => {
    it("cannot be archived", async () => {
      const orgId = await newOrganization(await addUser("Owner"));
      expect(
        await rejection(
          inOrg(
            orgId,
            sql`update core.workspaces set archived_at = now() where org_id = ${orgId} and number = 0`,
          ),
        ),
      ).toBe("workspaces_main_open");
    });

    it("cannot be deleted, nor renumbered to lose its protection", async () => {
      const orgId = await newOrganization(await addUser("Owner"));
      expect(
        await rejection(
          inOrg(
            orgId,
            sql`delete from core.workspaces where org_id = ${orgId} and number = 0`,
          ),
        ),
      ).toBe("workspaces_main_kept");
      expect(
        await rejection(
          inOrg(
            orgId,
            sql`update core.workspaces set number = 99 where org_id = ${orgId} and number = 0`,
          ),
        ),
      ).toBe("workspaces_number_fixed");
      expect((await workspacesOf(orgId)).map((row) => row.number)).toEqual([0]);
    });

    it("can be renamed", async () => {
      const orgId = await newOrganization(await addUser("Owner"));
      await inOrg(
        orgId,
        sql`update core.workspaces set name = 'Newsroom', name_key = 'newsroom' where org_id = ${orgId} and number = 0`,
      );
      const [main] = await inOrg<{ name: string }>(
        orgId,
        sql`select name from core.workspaces where org_id = ${orgId} and number = 0`,
      );
      expect(main?.name).toBe("Newsroom");
    });

    it("goes with its organization when the organization is deleted", async () => {
      const owner = await addUser("Owner");
      const orgId = await newOrganization(owner);
      await createWorkspace(db(), orgId, "Desk");

      await inOrg(
        orgId,
        sql`delete from core.organization where org_id = ${orgId}`,
      );

      const [left] = await inOrg<{ count: number }>(
        orgId,
        sql`select (select count(*) from core.workspaces)
                 + (select count(*) from core.workspace_members)
                 + (select count(*) from core.workspace_roles)
                 + (select count(*) from core.access_history) as count`,
      );
      expect(Number(left?.count)).toBe(0);
    });
  });

  describe("membership", () => {
    it("adds a member who accepts an invitation to the only workspace as contributor", async () => {
      const owner = await addUser("Owner");
      const orgId = await newOrganization(owner);
      const joiner = await addUser("Joiner");
      const { link } = await createInvitation(db(), {
        orgId,
        email: `${joiner}@example.com`,
        role: "admin",
        invitedBy: owner,
      });
      const token =
        new URLSearchParams(
          new URL(link ?? "", "http://app").hash.slice(1),
        ).get("token") ?? "";
      await acceptInvitation(db(), orgId, token, {
        id: joiner,
        email: `${joiner}@example.com`,
        emailVerified: true,
      });

      const [main] = await workspacesOf(orgId);
      expect(await membersOf(orgId)).toEqual(
        expect.arrayContaining([
          { workspace_id: main?.id, user_id: joiner, role: "contributor" },
        ]),
      );
      expect(await historyOf(orgId)).toContainEqual(
        expect.objectContaining({
          actor_id: joiner,
          subject_id: main?.id,
          change: expect.objectContaining({
            action: "member.added",
            userId: joiner,
          }),
        }),
      );
    });

    it("joins no workspace on acceptance while there are several", async () => {
      const owner = await addUser("Owner");
      const orgId = await newOrganization(owner);
      await createWorkspace(db(), orgId, "Second");
      const joiner = await addUser("Joiner");
      const { link } = await createInvitation(db(), {
        orgId,
        email: `${joiner}@example.com`,
        role: "member",
        invitedBy: owner,
      });
      const token =
        new URLSearchParams(
          new URL(link ?? "", "http://app").hash.slice(1),
        ).get("token") ?? "";
      await acceptInvitation(db(), orgId, token, {
        id: joiner,
        email: `${joiner}@example.com`,
        emailVerified: true,
      });
      const members = await membersOf(orgId);
      expect(members.map((row) => row.user_id)).not.toContain(joiner);
    });

    it("records the workspaces a removed member leaves, and removes them", async () => {
      const owner = await addUser("Owner");
      const orgId = await newOrganization(owner);
      const leaver = await addUser("Leaver");
      const [main] = await workspacesOf(orgId);
      await inOrg(
        orgId,
        sql`insert into core.membership (org_id, user_id, role) values (${orgId}, ${leaver}, 'member')`,
      );
      await inOrg(
        orgId,
        sql`insert into core.workspace_members (org_id, workspace_id, user_id, role_id)
            select ${orgId}, ${main?.id}, ${leaver}, id from core.workspace_roles
             where org_id = ${orgId} and key = 'reviewer'`,
      );

      await removeMember({ db: db(), cache }, orgId, owner, leaver);

      const members = await membersOf(orgId);
      expect(members.map((row) => row.user_id)).toEqual([owner]);
      expect(await historyOf(orgId)).toContainEqual(
        expect.objectContaining({
          actor_id: owner,
          subject_type: "workspace",
          subject_id: main?.id,
          change: expect.objectContaining({
            action: "member.removed",
            userId: leaver,
          }),
        }),
      );
    });
  });

  describe("organization roles", () => {
    it("never changes a workspace role when an organization role changes", async () => {
      const owner = await addUser("Owner");
      const orgId = await newOrganization(owner);
      const admin = await addUser("Admin");
      const [main] = await workspacesOf(orgId);
      await inOrg(
        orgId,
        sql`insert into core.membership (org_id, user_id, role) values (${orgId}, ${admin}, 'admin')`,
      );
      await inOrg(
        orgId,
        sql`insert into core.workspace_members (org_id, workspace_id, user_id, role_id)
            select ${orgId}, ${main?.id}, ${admin}, id from core.workspace_roles
             where org_id = ${orgId} and key = 'reviewer'`,
      );
      const roleOf = async () =>
        (await membersOf(orgId)).find((row) => row.user_id === admin)?.role;

      await changeMemberRole(
        { db: db(), cache },
        orgId,
        owner,
        admin,
        "member",
      );
      expect(await roleOf()).toBe("reviewer");
      await changeMemberRole({ db: db(), cache }, orgId, owner, admin, "owner");
      expect(await roleOf()).toBe("reviewer");
    });
  });

  describe("acting for the whole organization", () => {
    it("ends when the work fails, even if the caller goes on with the transaction", async () => {
      const orgId = await newOrganization(await addUser("Owner"));
      const after = await withOrgContext(db(), orgId, async (tx) => {
        await expect(
          asWholeOrganization(tx, async () => {
            await tx.execute(sql`select 1`);
            throw new Error("work failed");
          }),
        ).rejects.toThrow("work failed");
        const { rows: flag } = await tx.execute<{ value: string | null }>(
          sql`select current_setting('app.whole_org', true) as value`,
        );
        const { rows: seen } = await tx.execute(
          sql`select 1 from core.workspaces`,
        );
        return { flag: flag[0]?.value ?? "", seen: seen.length };
      });
      expect(after).toEqual({ flag: "", seen: 0 });
    });

    it("puts back a setting that was already on", async () => {
      const orgId = await newOrganization(await addUser("Owner"));
      const flag = await withOrgContext(db(), orgId, async (tx) => {
        await tx.execute(sql`select set_config('app.whole_org', 'on', true)`);
        await asWholeOrganization(tx, async () => undefined);
        const { rows } = await tx.execute<{ value: string }>(
          sql`select current_setting('app.whole_org', true) as value`,
        );
        return rows[0]?.value;
      });
      expect(flag).toBe("on");
    });
  });

  // The policies list the visible workspaces once per statement, not once
  // per row (#105, section 3): the scalar subquery is an InitPlan that runs
  // once, and no row filter calls a function.
  describe("visibility at scale", () => {
    const WORKSPACES = 100;
    // A member sees the open workspaces but workspace 0: 99 × 1,020 =
    // 100,980 rows.
    const PEOPLE = 1_020;
    let orgId: string;
    let owner: string;
    let member: string;
    /** In no workspace directly: every one through a team (#103). */
    let teamed: string;

    beforeAll(async () => {
      owner = await addUser("Owner");
      orgId = await newOrganization(owner);
      const prefix = randomUUID();
      await db().execute(
        sql`insert into auth.user (id, name, email, email_verified)
            select gen_random_uuid(), 'Person ' || n, ${prefix} || '-' || n || '@example.com', true
              from generate_series(1, ${PEOPLE}) n`,
      );
      await inOrg(
        orgId,
        sql`insert into core.membership (org_id, user_id, role)
            select ${orgId}, id, 'member' from auth.user where email like ${`${prefix}-%`}`,
      );
      await inOrg(
        orgId,
        sql`with numbers as (
              update core.organization set next_workspace_number = ${WORKSPACES + 1}
               where org_id = ${orgId} returning org_id
            )
            insert into core.workspaces (org_id, name, name_key, number, position)
            select ${orgId}, 'Desk ' || n, 'desk ' || n, n, n
              from numbers, generate_series(1, ${WORKSPACES}) n`,
      );
      // In batches: four foreign keys are checked for each row, and one
      // transaction for all of them would outlast the transaction timeout.
      const BATCH = 100;
      for (let offset = 0; offset < PEOPLE; offset += BATCH) {
        await inOrg(
          orgId,
          sql`insert into core.workspace_members (org_id, workspace_id, user_id, role_id)
              select ${orgId}, w.id, u.id, r.id
                from (select id from auth.user where email like ${`${prefix}-%`}
                       order by email limit ${BATCH} offset ${offset}) u
               cross join core.workspaces w
                join core.workspace_roles r on r.org_id = w.org_id and r.key = 'contributor'
               where w.org_id = ${orgId} and w.number > 0`,
        );
      }
      await inOrg(
        orgId,
        sql`update core.workspaces set archived_at = now() where org_id = ${orgId} and number = ${WORKSPACES}`,
      );
      await database.client.pool.query("analyze core.workspace_members");
      const [someone] = await inOrg<{ user_id: string }>(
        orgId,
        sql`select user_id from core.membership where org_id = ${orgId} and role = 'member' limit 1`,
      );
      member = someone?.user_id ?? "";
      teamed = await addUser("Teamed");
      await inOrg(
        orgId,
        sql`with added as (
              insert into core.membership (org_id, user_id, role)
              values (${orgId}, ${teamed}, 'member') returning org_id
            ), made as (
              insert into core.team (org_id, name, name_key)
              select org_id, 'Everyone', 'everyone' from added returning org_id, id
            ), joined as (
              insert into core.team_member (org_id, team_id, user_id)
              select org_id, id, ${teamed} from made returning org_id, team_id
            )
            insert into core.team_workspace (org_id, team_id, workspace_id, role_id)
            select j.org_id, j.team_id, w.id, r.id
              from joined j
              join core.workspaces w on w.org_id = j.org_id and w.number > 0
              join core.workspace_roles r on r.org_id = j.org_id and r.key = 'contributor'`,
      );
      await database.client.pool.query(
        "analyze core.team_member, core.team_workspace",
      );
    }, 120_000);

    const explain = async (userId: string) => {
      const [row] = await inOrg<{
        "QUERY PLAN": [{ Plan: PlanNode; "Execution Time": number }];
      }>(
        orgId,
        sql`explain (analyze, verbose, format json) select count(*) from core.workspace_members`,
        { userId },
      );
      const result = row?.["QUERY PLAN"][0];
      if (!result) throw new Error("No plan.");
      const { Plan: plan, "Execution Time": ms } = result;
      const nodes = planNodes(plan);
      const lists = nodes.filter((node) =>
        node.Output?.some((output) => output.includes("visible_workspaces()")),
      );
      return {
        ms,
        lists: lists.map((node) => ({
          initPlan: node["Subplan Name"]?.startsWith("InitPlan") ?? false,
          loops: node["Actual Loops"],
        })),
        filtersCallingIt: nodes.filter((node) =>
          node.Filter?.includes("visible_workspaces"),
        ).length,
      };
    };

    const count = async (userId: string) => {
      const [row] = await inOrg<{ count: string }>(
        orgId,
        sql`select count(*) as count from core.workspace_members`,
        { userId },
      );
      return Number(row?.count);
    };

    it("lists a member's workspaces once per statement", async () => {
      expect(await count(member)).toBe((WORKSPACES - 1) * PEOPLE);
      const plan = await explain(member);
      expect(plan.lists).toEqual([{ initPlan: true, loops: 1 }]);
      expect(plan.filtersCallingIt).toBe(0);
    }, 30_000);

    it("lists the workspaces of a member who is in them only through a team once per statement", async () => {
      expect(await count(teamed)).toBe((WORKSPACES - 1) * PEOPLE);
      const plan = await explain(teamed);
      expect(plan.lists).toEqual([{ initPlan: true, loops: 1 }]);
      expect(plan.filtersCallingIt).toBe(0);
    }, 30_000);

    it("lists an owner's workspaces once per statement", async () => {
      expect(await count(owner)).toBe(WORKSPACES * PEOPLE + 1);
      const plan = await explain(owner);
      expect(plan.lists).toEqual([{ initPlan: true, loops: 1 }]);
      expect(plan.filtersCallingIt).toBe(0);
    }, 30_000);

    // A delete that matches no row, so every row passes the policy.
    it("lists the workspaces an owner manages once per statement when writing", async () => {
      let result: { Plan: PlanNode; "Execution Time": number } | undefined;
      const undo = new Error("undo");
      await withOrgContext(db(), orgId, async (tx) => {
        await tx.execute(sql`select set_config('app.user_id', ${owner}, true)`);
        const { rows } = await tx.execute<{
          "QUERY PLAN": [{ Plan: PlanNode; "Execution Time": number }];
        }>(
          sql`explain (analyze, verbose, format json)
              delete from core.workspace_members where user_id::text = 'nobody'`,
        );
        result = rows[0]?.["QUERY PLAN"][0];
        throw undo;
      }).catch((error: unknown) => {
        if (error !== undo) throw error;
      });
      if (!result) throw new Error("No plan.");
      const nodes = planNodes(result.Plan);
      const lists = nodes.filter((node) =>
        node.Output?.some((output) => output.includes("managed_workspaces()")),
      );
      expect(
        lists.map((node) => ({
          initPlan: node["Subplan Name"]?.startsWith("InitPlan") ?? false,
          loops: node["Actual Loops"],
        })),
      ).toEqual([{ initPlan: true, loops: 1 }]);
      expect(
        nodes.filter((node) => node.Filter?.includes("managed_workspaces"))
          .length,
      ).toBe(0);
      if (process.env["PLAN_REPORT"]) {
        console.log(JSON.stringify(result, null, 1));
      }
    }, 30_000);
  });

  describe("Row-Level Security", () => {
    it("hides another organization's workspaces, members, roles and history", async () => {
      const orgA = await newOrganization(await addUser("Owner A"));
      const orgB = await newOrganization(await addUser("Owner B"));
      await createWorkspace(db(), orgA, "Only in A");

      const [seen] = await inOrg<Record<string, string>>(
        orgB,
        sql`select (select count(*) from core.workspaces where org_id = ${orgA}) as workspaces,
                   (select count(*) from core.workspace_members where org_id = ${orgA}) as members,
                   (select count(*) from core.workspace_roles where org_id = ${orgA}) as roles,
                   (select count(*) from core.access_history where org_id = ${orgA}) as history`,
      );
      expect(seen).toEqual({
        workspaces: "0",
        members: "0",
        roles: "0",
        history: "0",
      });
      // B still sees its own.
      expect((await workspacesOf(orgB)).map((row) => row.number)).toEqual([0]);
    });

    describe("by workspace", () => {
      let orgId: string;
      let owner: string;
      let admin: string;
      let member: string;
      let other: string;
      let desk: { id: string; number: number };
      let archived: { id: string; number: number };

      const join = (userId: string, role: string) =>
        inOrg(
          orgId,
          sql`insert into core.membership (org_id, user_id, role) values (${orgId}, ${userId}, ${role})`,
        );
      const add = (workspaceId: string, userId: string) =>
        inOrg(
          orgId,
          sql`insert into core.workspace_members (org_id, workspace_id, user_id, role_id)
              select ${orgId}, ${workspaceId}, ${userId}, id from core.workspace_roles
               where org_id = ${orgId} and key = 'contributor'`,
        );
      const numbersSeen = async (as: Parameters<typeof inOrg>[2]) =>
        (
          await inOrg<{ number: number }>(
            orgId,
            sql`select number from core.workspaces order by number`,
            as,
          )
        ).map((row) => row.number);
      const membershipsSeen = async (as: Parameters<typeof inOrg>[2]) =>
        (
          await inOrg<{ number: number; user_id: string }>(
            orgId,
            sql`select w.number, m.user_id
                  from core.workspace_members m
                  join core.workspaces w on w.org_id = m.org_id and w.id = m.workspace_id
                 order by w.number, m.user_id`,
            as,
          )
        ).map((row) => `${row.number}:${row.user_id}`);
      const membershipCount = async (as: Parameters<typeof inOrg>[2]) => {
        const [row] = await inOrg<{ count: string }>(
          orgId,
          sql`select count(*) as count from core.workspace_members`,
          as,
        );
        return Number(row?.count);
      };

      beforeAll(async () => {
        owner = await addUser("Owner");
        orgId = await newOrganization(owner);
        admin = await addUser("Admin");
        member = await addUser("Member");
        other = await addUser("Other");
        await join(admin, "admin");
        await join(member, "member");
        await join(other, "member");
        const [main] = await workspacesOf(orgId);
        desk = await createWorkspace(db(), orgId, "Desk");
        archived = await createWorkspace(db(), orgId, "Old desk");
        await add(main?.id ?? "", member);
        await add(desk.id, other);
        await add(archived.id, member);
        await inOrg(
          orgId,
          sql`update core.workspaces set archived_at = now() where org_id = ${orgId} and id = ${archived.id}`,
        );
      });

      it("shows a member only their workspaces and those workspaces' memberships", async () => {
        expect(await numbersSeen({ userId: member })).toEqual([0]);
        expect(await membershipsSeen({ userId: member })).toEqual(
          [`0:${member}`, `0:${owner}`].sort(),
        );
        expect(await numbersSeen({ userId: other })).toEqual([desk.number]);
        expect(await membershipsSeen({ userId: other })).toEqual([
          `${desk.number}:${other}`,
        ]);
      });

      it("hides an archived workspace and its memberships from its members, not from owners and admins", async () => {
        const all = [0, desk.number, archived.number];
        expect(await numbersSeen({ userId: owner })).toEqual(all);
        expect(await numbersSeen({ userId: admin })).toEqual(all);
        expect(await membershipsSeen({ userId: admin })).toContain(
          `${archived.number}:${member}`,
        );
        expect(await membershipsSeen({ userId: member })).not.toContain(
          `${archived.number}:${member}`,
        );
      });

      it("shows nothing to a transaction with only the organization set", async () => {
        expect(await numbersSeen("org-only")).toEqual([]);
        expect(await membershipCount("org-only")).toBe(0);
      });

      it("shows nothing to someone who is not a member of the organization", async () => {
        const stranger = await addUser("Stranger");
        expect(await numbersSeen({ userId: stranger })).toEqual([]);
        expect(await membershipCount({ userId: stranger })).toBe(0);
      });

      it("shows everything, archived included, to a transaction acting for the whole organization", async () => {
        expect(await numbersSeen("whole")).toEqual([
          0,
          desk.number,
          archived.number,
        ]);
        expect(await membershipCount("whole")).toBe(4);
      });

      it("lets a member neither rename nor remove a workspace they belong to", async () => {
        const renamed = await inOrg(
          orgId,
          sql`update core.workspaces set name = 'Mine', name_key = 'mine' where org_id = ${orgId} and number = 0 returning id`,
          { userId: member },
        );
        const removed = await inOrg(
          orgId,
          sql`delete from core.workspaces where org_id = ${orgId} and number = ${desk.number} returning id`,
          { userId: other },
        );
        expect(renamed).toEqual([]);
        expect(removed).toEqual([]);
        const rows = await inOrg<{ number: number; name: string | null }>(
          orgId,
          sql`select number, name from core.workspaces where org_id = ${orgId} and number in (0, ${desk.number}) order by number`,
        );
        expect(rows).toEqual([
          { number: 0, name: null },
          { number: desk.number, name: "Desk" },
        ]);
      });

      it("lets a member create no workspace", async () => {
        await expect(
          inOrg(
            orgId,
            sql`insert into core.workspaces (org_id, name, name_key, number) values (${orgId}, 'Own', 'own', 500)`,
            { userId: member },
          ),
        ).rejects.toThrow();
      });

      it("lets an owner rename a workspace", async () => {
        const renamed = await inOrg(
          orgId,
          sql`update core.workspaces set name = 'Desk', name_key = 'desk' where org_id = ${orgId} and id = ${desk.id} returning id`,
          { userId: owner },
        );
        expect(renamed).toEqual([{ id: desk.id }]);
      });

      it("lists nothing when called from inside its own read", async () => {
        const list = await withOrgContext(db(), orgId, async (tx) => {
          await tx.execute(
            sql`select set_config('app.user_id', ${owner}, true)`,
          );
          await tx.execute(
            sql`select set_config('app.workspace_visibility', 'on', true)`,
          );
          const { rows } = await tx.execute<{ list: string[] }>(
            sql`select core.visible_workspaces() as list`,
          );
          return rows[0]?.list;
        });
        expect(list).toEqual([]);
      });

      it("lets a member write no membership of a workspace they cannot open", async () => {
        await expect(
          inOrg(
            orgId,
            sql`insert into core.workspace_members (org_id, workspace_id, user_id, role_id)
                select ${orgId}, ${desk.id}, ${member}, id from core.workspace_roles
                 where org_id = ${orgId} and key = 'contributor'`,
            { userId: member },
          ),
        ).rejects.toThrow();
      });
    });

    it("shows nothing outside a transaction that sets the organization", async () => {
      const { rows } = await db().execute(
        sql`select 1 from core.workspaces union all select 1 from core.workspace_members`,
      );
      expect(rows).toEqual([]);
    });

    it("refuses a workspace written for another organization", async () => {
      const orgA = await newOrganization(await addUser("Owner A"));
      const orgB = await newOrganization(await addUser("Owner B"));
      await expect(
        inOrg(
          orgB,
          sql`insert into core.workspaces (org_id, name, name_key, number) values (${orgA}, 'Intruder', 'intruder', 50)`,
        ),
      ).rejects.toThrow();
    });
  });

  // Who is in a workspace is written only by those who may manage it (#103):
  // `core.managed_workspaces()` lists the workspaces where the transaction
  // holds `workspace.members.manage`, through a direct role or a team's, and
  // every one for owners, admins and core. Reading stays as it was.
  describe("who may write who is in a workspace", () => {
    let orgId: string;
    let desk: string;
    const roles: Record<string, string> = {};
    const people: Record<string, string> = {};
    const teamIds: Record<string, string> = {};

    /** The rows `query` returns as `userId`, or "refused"; always undone. */
    const attempt = async (
      userId: string,
      query: ReturnType<typeof sql>,
    ): Promise<number | "refused"> => {
      const undo = new Error("undo");
      let count = 0;
      try {
        await withOrgContext(db(), orgId, async (tx) => {
          await tx.execute(
            sql`select set_config('app.user_id', ${userId}, true)`,
          );
          count = (await tx.execute(query)).rows.length;
          throw undo;
        });
      } catch (error) {
        if (error === undo) return count;
        let current: unknown = error;
        while (current && typeof current === "object") {
          const { message, cause } = current as {
            message?: unknown;
            cause?: unknown;
          };
          if (
            typeof message === "string" &&
            message.includes("violates row-level security policy")
          ) {
            return "refused";
          }
          current = cause;
        }
        throw error;
      }
      return count;
    };

    const writes = (userId: string) => ({
      addMember: attempt(
        userId,
        sql`insert into core.workspace_members (org_id, workspace_id, user_id, role_id)
            values (${orgId}, ${desk}, ${people["outsider"]}, ${roles["manager"]}) returning 1`,
      ),
      changeMember: attempt(
        userId,
        sql`update core.workspace_members set role_id = ${roles["manager"]}
             where workspace_id = ${desk} and user_id = ${people["plain"]} returning 1`,
      ),
      removeMember: attempt(
        userId,
        sql`delete from core.workspace_members
             where workspace_id = ${desk} and user_id = ${people["plain"]} returning 1`,
      ),
      addTeam: attempt(
        userId,
        sql`insert into core.team_workspace (org_id, team_id, workspace_id, role_id)
            values (${orgId}, ${teamIds["spare"]}, ${desk}, ${roles["manager"]}) returning 1`,
      ),
      changeTeam: attempt(
        userId,
        sql`update core.team_workspace set role_id = ${roles["manager"]}
             where workspace_id = ${desk} and team_id = ${teamIds["crew"]} returning 1`,
      ),
      removeTeam: attempt(
        userId,
        sql`delete from core.team_workspace
             where workspace_id = ${desk} and team_id = ${teamIds["crew"]} returning 1`,
      ),
    });

    const outcome = async (userId: string) => {
      const pending = writes(userId);
      return {
        addMember: await pending.addMember,
        changeMember: await pending.changeMember,
        removeMember: await pending.removeMember,
        addTeam: await pending.addTeam,
        changeTeam: await pending.changeTeam,
        removeTeam: await pending.removeTeam,
      };
    };

    beforeAll(async () => {
      people["owner"] = await addUser("Owner");
      orgId = await newOrganization(people["owner"]);
      desk = (await createWorkspace(db(), orgId, "Desk")).id;
      for (const name of [
        "plain",
        "teamPlain",
        "manager",
        "teamManager",
        "outsider",
      ]) {
        people[name] = await addUser(name);
        await inOrg(
          orgId,
          sql`insert into core.membership (org_id, user_id, role)
              values (${orgId}, ${people[name]}, 'member')`,
        );
      }
      for (const row of await inOrg<{ id: string; key: string }>(
        orgId,
        sql`select id, key from core.workspace_roles where org_id = ${orgId} and key is not null`,
      )) {
        roles[row.key] = row.id;
      }
      await inOrg(
        orgId,
        sql`insert into core.workspace_members (org_id, workspace_id, user_id, role_id)
            values (${orgId}, ${desk}, ${people["plain"]}, ${roles["contributor"]}),
                   (${orgId}, ${desk}, ${people["manager"]}, ${roles["manager"]})`,
      );
      // Crew gives the contributor role in the desk, Leads the manager role;
      // Spare is in no workspace.
      for (const [key, member, role] of [
        ["crew", "teamPlain", "contributor"],
        ["leads", "teamManager", "manager"],
        ["spare", undefined, undefined],
      ] as const) {
        const [team] = await inOrg<{ id: string }>(
          orgId,
          sql`insert into core.team (org_id, name, name_key)
              values (${orgId}, ${key}, ${key}) returning id`,
        );
        teamIds[key] = team?.id ?? "";
        if (member) {
          await inOrg(
            orgId,
            sql`insert into core.team_member (org_id, team_id, user_id)
                values (${orgId}, ${teamIds[key]}, ${people[member]})`,
          );
        }
        if (role) {
          await inOrg(
            orgId,
            sql`insert into core.team_workspace (org_id, team_id, workspace_id, role_id)
                values (${orgId}, ${teamIds[key]}, ${desk}, ${roles[role]})`,
          );
        }
      }
    });

    it("refuses a plain member and a plain team member, who still read both tables", async () => {
      const refused = {
        addMember: "refused",
        changeMember: 0,
        removeMember: 0,
        addTeam: "refused",
        changeTeam: 0,
        removeTeam: 0,
      };
      for (const name of ["plain", "teamPlain"]) {
        expect(await outcome(people[name] ?? "")).toEqual(refused);
        const [seen] = await inOrg<{ members: string; teams: string }>(
          orgId,
          sql`select (select count(*) from core.workspace_members where workspace_id = ${desk}) as members,
                     (select count(*) from core.team_workspace where workspace_id = ${desk}) as teams`,
          { userId: people[name] ?? "" },
        );
        expect(seen).toEqual({ members: "2", teams: "2" });
      }
    });

    it("lets a manager, a manager through a team and an owner write both", async () => {
      const allowed = {
        addMember: 1,
        changeMember: 1,
        removeMember: 1,
        addTeam: 1,
        changeTeam: 1,
        removeTeam: 1,
      };
      for (const name of ["manager", "teamManager", "owner"]) {
        expect(await outcome(people[name] ?? "")).toEqual(allowed);
      }
    });

    // An update reads the list once for the rows it may change (USING) and
    // once for what they become (WITH CHECK): once per statement each.
    it("lists the workspaces a manager manages once per statement", async () => {
      let plan: PlanNode | undefined;
      const undo = new Error("undo");
      await withOrgContext(db(), orgId, async (tx) => {
        await tx.execute(
          sql`select set_config('app.user_id', ${people["manager"]}, true)`,
        );
        const { rows } = await tx.execute<{
          "QUERY PLAN": [{ Plan: PlanNode }];
        }>(
          sql`explain (analyze, verbose, format json)
              update core.workspace_members set role_id = role_id`,
        );
        plan = rows[0]?.["QUERY PLAN"][0].Plan;
        throw undo;
      }).catch((error: unknown) => {
        if (error !== undo) throw error;
      });
      if (!plan) throw new Error("No plan.");
      const nodes = planNodes(plan);
      const lists = nodes.filter((node) =>
        node.Output?.some((output) => output.includes("managed_workspaces()")),
      );
      expect(
        lists.map((node) => ({
          initPlan: node["Subplan Name"]?.startsWith("InitPlan") ?? false,
          loops: node["Actual Loops"],
        })),
      ).toEqual([
        { initPlan: true, loops: 1 },
        { initPlan: true, loops: 1 },
      ]);
      expect(
        nodes.filter((node) => node.Filter?.includes("managed_workspaces"))
          .length,
      ).toBe(0);
    });
  });
});
