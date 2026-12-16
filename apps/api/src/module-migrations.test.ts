// Each installed module's migrations at startup, into its own schema (#26;
// module contract, sections 7 and 11).
import {
  CoreSchemaError,
  ModuleMigrationError,
  createDatabase,
  migrateCore,
  migrateModules,
} from "@mediaapp/core/host";
import { type TestDatabase, createTestDatabase } from "./testing.ts";

const fixture = (name: string) =>
  new URL(`./fixtures/module-migrations/${name}/`, import.meta.url);

describe("module migrations", () => {
  let database: TestDatabase;
  const query = async (sql: string, params: unknown[] = []) =>
    (await database.client.pool.query(sql, params)).rows;

  beforeAll(async () => {
    database = await createTestDatabase();
  });

  afterAll(async () => {
    await database.drop();
  });

  it("applies a module's migrations into its own schema, once", async () => {
    const notes = { id: "notes", migrations: fixture("notes") };
    // Several instances starting at once take turns.
    await Promise.all([
      migrateModules(database.client, [notes]),
      migrateModules(database.client, [notes]),
    ]);
    // Running again on the next startup changes nothing.
    await migrateModules(database.client, [notes]);

    const columns = await query(
      "select column_name from information_schema.columns where table_schema = 'notes' and table_name = 'note' order by ordinal_position",
    );
    // The second migration is unqualified and still lands in "notes".
    expect(columns.map((row) => row.column_name)).toEqual([
      "id",
      "org_id",
      "text",
      "title",
    ]);
    expect(
      await query("select count(*)::int as n from drizzle.notes_migrations"),
    ).toEqual([{ n: 2 }]);
    expect(
      await query(
        "select count(*)::int as n from information_schema.tables where table_schema = 'public'",
      ),
    ).toEqual([{ n: 0 }]);
  });

  it("creates the schema of a module without migrations", async () => {
    await migrateModules(database.client, [{ id: "work-monitoring" }]);
    expect(
      await query(
        "select schema_name from information_schema.schemata where schema_name = 'work_monitoring'",
      ),
    ).toHaveLength(1);
  });

  it("refuses a table without org_id or forced Row-Level Security", async () => {
    const run = migrateModules(database.client, [
      { id: "open-notes", migrations: fixture("no-rls") },
    ]);
    await expect(run).rejects.toThrow(ModuleMigrationError);
    await expect(run).rejects.toThrow(
      [
        'module "open-notes" breaks the data rules (module contract, section 12):',
        'table "open_notes"."open" has no org_id column',
        'table "open_notes"."open" does not enable row level security',
      ].join("\n"),
    );
  });

  it("accepts a workspace-level table whose policy has the agreed form", async () => {
    await migrateModules(database.client, [
      { id: "cards", migrations: fixture("cards") },
    ]);
    expect(
      await query(
        "select table_name from information_schema.tables where table_schema = 'cards'",
      ),
    ).toEqual([{ table_name: "card" }]);
  });

  it("refuses a table with workspace_id whose policy lacks the agreed form, naming it", async () => {
    const run = migrateModules(database.client, [
      { id: "loose-cards", migrations: fixture("loose-cards") },
    ]);
    await expect(run).rejects.toThrow(ModuleMigrationError);
    await expect(run).rejects.toThrow(
      [
        'module "loose-cards" breaks the data rules (module contract, section 12):',
        'table "loose_cards"."card" has a workspace_id column and its policy "card_current" lacks workspace_id = any ((select core.visible_workspaces())::uuid[])',
      ].join("\n"),
    );
  });

  it("refuses to start when one of core's own tables has workspace_id and a policy without the form", async () => {
    // Core's own tables pass the same check, but for the ones it lists as
    // exempt; core.parked_job is one, and every test database starts.
    await query(
      `create table core.stray (org_id uuid not null, workspace_id uuid not null);
       alter table core.stray enable row level security;
       create policy stray_current on core.stray
         using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)`,
    );
    try {
      const run = migrateCore(database.client);
      await expect(run).rejects.toThrow(CoreSchemaError);
      await expect(run).rejects.toThrow(
        'table "core"."stray" has a workspace_id column and its policy "stray_current" lacks workspace_id = any ((select core.visible_workspaces())::uuid[])',
      );
    } finally {
      await query("drop table core.stray");
    }
    await migrateCore(database.client);
  });

  it("finds the form whatever the connection's search path", async () => {
    // With core on the search path, PostgreSQL would print the function
    // without its schema; the check fixes the path while it reads.
    const [{ name }] = (await query("select current_database() as name")) as [
      { name: string },
    ];
    await query(`alter database "${name}" set search_path = core, public`);
    const { connectionString } = (
      database.client.pool as unknown as {
        options: { connectionString: string };
      }
    ).options;
    const fresh = createDatabase({ url: connectionString, max: 1 });
    try {
      expect(
        (await fresh.pool.query("show search_path")).rows[0].search_path,
      ).toBe("core, public");
      await migrateCore(fresh);
      await migrateModules(fresh, [
        { id: "cards", migrations: fixture("cards") },
      ]);
    } finally {
      await fresh.close();
      await query(`alter database "${name}" reset search_path`);
    }
  });

  it("names the module whose migration fails, and applies none of it", async () => {
    const run = migrateModules(database.client, [
      { id: "broken", migrations: fixture("broken") },
    ]);
    await expect(run).rejects.toThrow(ModuleMigrationError);
    await expect(run).rejects.toThrow('module "broken": migrations failed');
    expect(
      await query(
        "select table_name from information_schema.tables where table_schema = 'broken'",
      ),
    ).toEqual([]);
  });

  it("stops at the first failing module", async () => {
    await expect(
      migrateModules(database.client, [
        { id: "broken", migrations: fixture("broken") },
        { id: "later" },
      ]),
    ).rejects.toThrow(ModuleMigrationError);
    expect(
      await query(
        "select schema_name from information_schema.schemata where schema_name = 'later'",
      ),
    ).toEqual([]);
  });
});
