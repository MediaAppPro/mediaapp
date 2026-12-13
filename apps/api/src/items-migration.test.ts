// The items migration gives organizations that already exist the default
// types and kinds (#91, section 2), and leaves Row-Level Security forced.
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
import { migrateCore, withOrgContext } from "@mediaapp/core/host";
import { DEFAULT_ITEM_TYPES, DEFAULT_LINK_KINDS } from "@mediaapp/shared";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { type TestDatabase, createTestDatabase } from "./testing.ts";

const MIGRATIONS = fileURLToPath(
  new URL("../../../packages/core/migrations", import.meta.url),
);
/** The last migration before items. */
const BEFORE_ITEMS = "0011_search_documents_rls";

describe("items migration", () => {
  let database: TestDatabase;
  let folder: string;

  beforeAll(async () => {
    database = await createTestDatabase({ migrate: false });
    // Core's migrations up to the one before items.
    folder = mkdtempSync(join(tmpdir(), "mediaapp-migrations-"));
    cpSync(MIGRATIONS, folder, { recursive: true });
    const journalPath = join(folder, "meta", "_journal.json");
    const journal = JSON.parse(readFileSync(journalPath, "utf8")) as {
      entries: { tag: string }[];
    };
    const last = journal.entries.findIndex(({ tag }) => tag === BEFORE_ITEMS);
    journal.entries = journal.entries.slice(0, last + 1);
    writeFileSync(journalPath, JSON.stringify(journal));
  });

  afterAll(async () => {
    rmSync(folder, { recursive: true, force: true });
    await database.drop();
  });

  it("adds the defaults to existing organizations and keeps RLS forced", async () => {
    const { db } = database.client;
    await migrate(drizzle({ client: database.client.pool }), {
      migrationsFolder: folder,
      migrationsTable: "core_migrations",
      migrationsSchema: "drizzle",
    });
    const orgId = randomUUID();
    await withOrgContext(db, orgId, (tx) =>
      tx.execute(
        sql`insert into core.organization (org_id, slug, name) values (${orgId}, 'existing', 'Existing')`,
      ),
    );

    await migrateCore(database.client);

    const { rows } = await withOrgContext(db, orgId, (tx) =>
      tx.execute<{ kind: string; key: string }>(sql`
        select 'type' as kind, key from core.item_types
        union all
        select 'kind', key from core.item_link_kinds
        order by kind, key`),
    );
    expect(
      rows.filter((row) => row.kind === "type").map((row) => row.key),
    ).toEqual([...DEFAULT_ITEM_TYPES].sort());
    expect(
      rows.filter((row) => row.kind === "kind").map((row) => row.key),
    ).toEqual([...DEFAULT_LINK_KINDS].sort());

    const { rows: forced } = await database.client.pool.query<{
      relname: string;
    }>(
      `select relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'core' and c.relkind = 'r'
          and c.relrowsecurity and c.relforcerowsecurity
        order by relname`,
    );
    expect(forced.map((row) => row.relname)).toEqual(
      expect.arrayContaining([
        "organization",
        "items",
        "item_types",
        "item_link_kinds",
        "item_programmes",
        "item_history",
      ]),
    );
  });
});
