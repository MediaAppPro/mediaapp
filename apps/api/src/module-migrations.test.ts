// Each installed module's migrations at startup, into its own schema (#26;
// module contract, sections 7 and 11).
import { ModuleMigrationError, migrateModules } from "@mediaapp/core/host";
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
        'module "open-notes" breaks the data rules (module contract, section 11):',
        'table "open_notes"."open" has no org_id column',
        'table "open_notes"."open" does not enable row level security',
      ].join("\n"),
    );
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
