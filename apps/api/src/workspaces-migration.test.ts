// The workspaces migration gives every organization that already exists
// workspace 0 and the starting roles, and adds every member to workspace 0
// as contributor, owners and admins included (#105, section 6).
import { randomUUID } from "node:crypto";
import {
  cpSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  applyPermissionDefaults,
  declaredPermissions,
  migrateCore,
  withOrgContext,
} from "@mediaapp/core/host";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { type TestDatabase, createTestDatabase } from "./testing.ts";

const MIGRATIONS = fileURLToPath(
  new URL("../../../packages/core/migrations", import.meta.url),
);
/** The first migration of workspaces. */
const WORKSPACES = /^\d{4}_visible_workspaces$/;

describe("workspaces migration", () => {
  let database: TestDatabase;
  let folder: string;

  beforeAll(async () => {
    database = await createTestDatabase({ migrate: false });
    // Core's migrations up to the one before workspaces.
    folder = mkdtempSync(join(tmpdir(), "mediaapp-migrations-"));
    cpSync(MIGRATIONS, folder, { recursive: true });
    const journalPath = join(folder, "meta", "_journal.json");
    const journal = JSON.parse(readFileSync(journalPath, "utf8")) as {
      entries: { tag: string }[];
    };
    const first = journal.entries.findIndex(({ tag }) => WORKSPACES.test(tag));
    if (first < 0) throw new Error("No workspaces migration.");
    journal.entries = journal.entries.slice(0, first);
    writeFileSync(journalPath, JSON.stringify(journal));
  });

  afterAll(async () => {
    rmSync(folder, { recursive: true, force: true });
    await database.drop();
  });

  it("puts every member of an existing organization into workspace 0", async () => {
    const { db, pool } = database.client;
    await migrate(drizzle({ client: pool }), {
      migrationsFolder: folder,
      migrationsTable: "core_migrations",
      migrationsSchema: "drizzle",
    });
    const orgId = randomUUID();
    const people = {
      owner: randomUUID(),
      admin: randomUUID(),
      member: randomUUID(),
    };
    for (const [role, id] of Object.entries(people)) {
      await db.execute(
        sql`insert into auth.user (id, name, email, email_verified) values (${id}, ${role}, ${`${role}@example.com`}, true)`,
      );
    }
    await withOrgContext(db, orgId, async (tx) => {
      await tx.execute(
        sql`insert into core.organization (org_id, slug, name) values (${orgId}, 'existing', 'Existing')`,
      );
      for (const [role, id] of Object.entries(people)) {
        await tx.execute(
          sql`insert into core.membership (org_id, user_id, role) values (${orgId}, ${id}, ${role})`,
        );
      }
    });

    await migrateCore(database.client);

    // Read as core and jobs do, acting for the whole organization.
    const read = <T extends Record<string, unknown>>(
      query: ReturnType<typeof sql>,
    ) =>
      withOrgContext(db, orgId, async (tx) => {
        await tx.execute(sql`select set_config('app.whole_org', 'on', true)`);
        return (await tx.execute<T>(query)).rows;
      });

    const workspaces = await read<{ id: string; number: number; key: string }>(
      sql`select id, number, key from core.workspaces`,
    );
    expect(workspaces).toHaveLength(1);
    expect(workspaces[0]).toMatchObject({ number: 0, key: "default" });

    const roles = await read<{ key: string }>(
      sql`select key from core.workspace_roles order by position`,
    );
    expect(roles.map((row) => row.key)).toEqual([
      "manager",
      "contributor",
      "reviewer",
    ]);

    const members = await read<{
      workspace_id: string;
      user_id: string;
      role: string;
    }>(
      sql`select m.workspace_id, m.user_id, r.key as role
            from core.workspace_members m
            join core.workspace_roles r on r.org_id = m.org_id and r.id = m.role_id`,
    );
    expect(members).toHaveLength(3);
    expect(members).toEqual(
      expect.arrayContaining([
        {
          workspace_id: workspaces[0]?.id,
          user_id: people.owner,
          role: "contributor",
        },
        {
          workspace_id: workspaces[0]?.id,
          user_id: people.admin,
          role: "contributor",
        },
        {
          workspace_id: workspaces[0]?.id,
          user_id: people.member,
          role: "contributor",
        },
      ]),
    );

    const [org] = await read<{ next: number }>(
      sql`select next_workspace_number as next from core.organization`,
    );
    expect(org?.next).toBe(1);
    expect(await read(sql`select 1 from core.access_history`)).toEqual([]);

    const { rows: forced } = await pool.query<{ relname: string }>(
      `select relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'core' and c.relkind = 'r'
          and c.relrowsecurity and c.relforcerowsecurity
        order by relname`,
    );
    expect(forced.map((row) => row.relname)).toEqual(
      expect.arrayContaining([
        "organization",
        "workspaces",
        "workspace_roles",
        "workspace_members",
        "access_history",
        "workspace_role_permissions",
        "permission_defaults",
      ]),
    );

    // At startup, after the migrations, the starting roles get the defaults
    // of the declared workspace-scoped permissions (#105, section 6).
    expect(await applyPermissionDefaults(db, declaredPermissions([]))).toBe(1);
    const grants = await read<{ role: string; permission: string }>(
      sql`select r.key as role, p.permission
            from core.workspace_role_permissions p
            join core.workspace_roles r on r.org_id = p.org_id and r.id = p.role_id`,
    );
    expect(grants).toEqual([
      { role: "manager", permission: "workspace.members.manage" },
    ]);
  });
});
