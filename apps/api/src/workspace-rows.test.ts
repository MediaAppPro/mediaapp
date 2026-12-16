// Who a module's transaction acts for (#105, PR 5; module contract, section
// 20): `ctx.db.tx` sets `app.user_id` for a request and `app.whole_org` for
// an event handler or a job, local to the transaction, so the policy of a
// workspace-level table shows a member only the workspaces they can open.
import { randomUUID } from "node:crypto";
import {
  type Cache,
  type DatabaseClient,
  type ModuleContext,
  type ModuleRegistry,
  type RuntimeLogger,
  createDatabase,
  createModuleContext,
  createModuleRegistry,
  createOrganization,
  createWorkspace,
  defineModule,
  migrateModules,
  syncMultiTenant,
  withOrgContext,
} from "@mediaapp/core/host";
import type { Role } from "@mediaapp/shared";
import { sql } from "drizzle-orm";
import {
  type TestDatabase,
  createTestCache,
  createTestDatabase,
} from "./testing.ts";

/** A module with one workspace-level table, `cards.card`. */
const cards = defineModule({
  id: "cards",
  migrations: new URL("./fixtures/module-migrations/cards/", import.meta.url),
});

const quietLog: RuntimeLogger = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
  child: () => quietLog,
};

describe("the rows a module's transaction sees", () => {
  let database: TestDatabase;
  let cache: Cache;
  let registry: ModuleRegistry;
  let orgId: string;
  let owner: string;
  /** In Studio and in Old desk (archived); not in workspace 0 or Desk. */
  let member: string;
  /** In no workspace. */
  let loner: string;
  /** Workspace ids by card title. */
  const workspaceOf: Record<string, string> = {};

  const db = () => database.client.db;

  const addUser = async (name: string): Promise<string> => {
    const id = randomUUID();
    await db().execute(
      sql`insert into auth.user (id, name, email, email_verified) values (${id}, ${name}, ${`${id}@example.com`}, true)`,
    );
    return id;
  };

  /** Core's own work, acting for the whole organization. */
  const asCore = (query: ReturnType<typeof sql>) =>
    withOrgContext(db(), orgId, async (tx) => {
      await tx.execute(sql`select set_config('app.whole_org', 'on', true)`);
      return (await tx.execute<{ id: string }>(query)).rows;
    });

  /** The `ctx` of a request by `userId`, or of a job without one. */
  const ctxOf = (
    user?: { id: string; role: Role },
    client: DatabaseClient = database.client,
  ): ModuleContext =>
    createModuleContext({
      services: { db: client.db, cache },
      registry,
      moduleId: "cards",
      orgId,
      ...(user ? { user } : {}),
      log: quietLog,
    });

  const titlesSeen = (ctx: ModuleContext) =>
    ctx.db.tx(async (tx) =>
      (
        await tx.execute<{ title: string }>(
          sql`select title from cards.card order by title`,
        )
      ).rows.map((row) => row.title),
    );

  beforeAll(async () => {
    database = await createTestDatabase();
    cache = await createTestCache();
    await syncMultiTenant(db(), true);
    await migrateModules(database.client, [cards]);
    registry = createModuleRegistry([cards]);

    owner = await addUser("Owner");
    member = await addUser("Member");
    loner = await addUser("Loner");
    orgId = await createOrganization(db(), true, owner, {
      name: "Alpha",
      slug: "alpha",
    });
    await asCore(
      sql`insert into core.membership (org_id, user_id, role)
          values (${orgId}, ${member}, 'member'), (${orgId}, ${loner}, 'member')`,
    );
    const studio = await createWorkspace(db(), orgId, "Studio");
    const desk = await createWorkspace(db(), orgId, "Desk");
    const old = await createWorkspace(db(), orgId, "Old desk");
    for (const workspace of [studio, old]) {
      await asCore(
        sql`insert into core.workspace_members (org_id, workspace_id, user_id, role_id)
            select ${orgId}, ${workspace.id}, ${member}, id from core.workspace_roles
             where org_id = ${orgId} and key = 'contributor'`,
      );
    }
    await asCore(
      sql`update core.workspaces set archived_at = now() where org_id = ${orgId} and id = ${old.id}`,
    );

    // A job writes one card in each workspace: it acts for the whole
    // organization, so the policy lets it write in every one.
    const [main] = await asCore(
      sql`select id from core.workspaces where org_id = ${orgId} and number = 0`,
    );
    Object.assign(workspaceOf, {
      main: main?.id,
      studio: studio.id,
      desk: desk.id,
      old: old.id,
    });
    await ctxOf().db.tx(async (tx) => {
      for (const [title, workspaceId] of Object.entries(workspaceOf)) {
        await tx.execute(
          sql`insert into cards.card (org_id, workspace_id, title) values (${orgId}, ${workspaceId}, ${title})`,
        );
      }
    });
  });

  afterAll(async () => {
    cache.disconnect();
    await database.drop();
  });

  it("shows a member only the rows of the open workspaces they belong to", async () => {
    expect(await titlesSeen(ctxOf({ id: member, role: "member" }))).toEqual([
      "studio",
    ]);
  });

  it("shows a member of no workspace no rows", async () => {
    expect(await titlesSeen(ctxOf({ id: loner, role: "member" }))).toEqual([]);
  });

  it("shows a job every row, an archived workspace's included", async () => {
    expect(await titlesSeen(ctxOf())).toEqual([
      "desk",
      "main",
      "old",
      "studio",
    ]);
  });

  it("shows an owner every row without being a member of the workspaces", async () => {
    expect(await titlesSeen(ctxOf({ id: owner, role: "owner" }))).toEqual([
      "desk",
      "main",
      "old",
      "studio",
    ]);
  });

  it("refuses a member's write into a workspace they cannot open", async () => {
    const ctx = ctxOf({ id: member, role: "member" });
    for (const title of ["desk", "old"]) {
      await expect(
        ctx.db.tx((tx) =>
          tx.execute(
            sql`insert into cards.card (org_id, workspace_id, title) values (${orgId}, ${workspaceOf[title] ?? ""}, 'mine')`,
          ),
        ),
      ).rejects.toThrow();
    }
    await ctx.db.tx((tx) =>
      tx.execute(
        sql`insert into cards.card (org_id, workspace_id, title) values (${orgId}, ${workspaceOf["studio"] ?? ""}, 'studio 2')`,
      ),
    );
    expect(await titlesSeen(ctx)).toEqual(["studio", "studio 2"]);
    await ctx.db.tx((tx) =>
      tx.execute(sql`delete from cards.card where title = 'studio 2'`),
    );
  });

  it("leaves neither the user nor the whole organization on the pooled connection", async () => {
    // One connection, so every transaction below runs on the same one.
    const { connectionString } = (
      database.client.pool as unknown as {
        options: { connectionString: string };
      }
    ).options;
    const solo = createDatabase({ url: connectionString, max: 1 });
    try {
      interface State extends Record<string, unknown> {
        pid: number;
        user: string;
        whole: string;
        cards: number;
      }
      const state = sql`select pg_backend_pid() as pid,
                               coalesce(current_setting('app.user_id', true), '') as "user",
                               coalesce(current_setting('app.whole_org', true), '') as whole,
                               (select count(*)::int from cards.card) as cards`;
      const inside = (ctx: ModuleContext) =>
        ctx.db.tx(async (tx) => (await tx.execute<State>(state)).rows[0]);
      /** The next transaction on the connection, setting only the organization. */
      const after = () =>
        withOrgContext(
          solo.db,
          orgId,
          async (tx) => (await tx.execute<State>(state)).rows[0],
        );

      const asMember = await inside(
        ctxOf({ id: member, role: "member" }, solo),
      );
      expect(asMember).toMatchObject({ user: member, whole: "", cards: 1 });
      const afterMember = await after();
      expect(afterMember).toEqual({
        pid: asMember?.pid,
        user: "",
        whole: "",
        cards: 0,
      });

      const asJob = await inside(ctxOf(undefined, solo));
      expect(asJob).toMatchObject({
        pid: asMember?.pid,
        user: "",
        whole: "on",
      });
      expect(asJob?.cards).toBe(4);
      expect(await after()).toEqual({
        pid: asMember?.pid,
        user: "",
        whole: "",
        cards: 0,
      });

      // A transaction that fails is rolled back with its settings too.
      await expect(
        ctxOf(undefined, solo).db.tx(async () => {
          throw new Error("roll back");
        }),
      ).rejects.toThrow("roll back");
      expect(await after()).toMatchObject({ user: "", whole: "", cards: 0 });

      // And outside any transaction there is nothing either.
      const { rows } = await solo.pool.query<{ user: string; whole: string }>(
        `select coalesce(current_setting('app.user_id', true), '') as "user",
                coalesce(current_setting('app.whole_org', true), '') as whole`,
      );
      expect(rows).toEqual([{ user: "", whole: "" }]);
    } finally {
      await solo.close();
    }
  });

  it("shows a user of two organizations only the set organization's rows, and both with none set", async () => {
    const beta = await createOrganization(db(), true, owner, {
      name: "Beta",
      slug: "beta",
    });
    const count = async (
      setOrg: boolean,
    ): Promise<{ memberships: string[]; organizations: string[] }> =>
      db().transaction(async (tx) => {
        if (setOrg) {
          await tx.execute(
            sql`select set_config('app.org_id', ${orgId}, true)`,
          );
        }
        await tx.execute(sql`select set_config('app.user_id', ${owner}, true)`);
        const memberships = await tx.execute<{ org_id: string }>(
          sql`select org_id from core.membership where user_id = ${owner} order by org_id`,
        );
        const organizations = await tx.execute<{ org_id: string }>(
          sql`select org_id from core.organization order by org_id`,
        );
        return {
          memberships: memberships.rows.map((row) => row.org_id),
          organizations: organizations.rows.map((row) => row.org_id),
        };
      });

    // With the organization set, only its own rows.
    expect(await count(true)).toEqual({
      memberships: [orgId],
      organizations: [orgId],
    });
    // A module's request transaction sets both too.
    const throughCtx = await ctxOf({ id: owner, role: "owner" }).db.tx(
      async (tx) =>
        (
          await tx.execute<{ org_id: string }>(
            sql`select org_id from core.membership where user_id = ${owner}`,
          )
        ).rows.map((row) => row.org_id),
    );
    expect(throughCtx).toEqual([orgId]);
    // With only the user set, as at sign-in and in the organization chooser,
    // every organization they belong to.
    const both = [orgId, beta].sort();
    expect(await count(false)).toEqual({
      memberships: both,
      organizations: both,
    });
  });
});
