// The home workspace migration gives every existing item workspace 0 of its
// organization as its home, then makes the column required (#105, sections
// 4 and 6).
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
  migrateCore,
  syncMultiTenant,
  withOrgContext,
} from "@mediaapp/core/host";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { type TestDatabase, createTestDatabase } from "./testing.ts";

const MIGRATIONS = fileURLToPath(
  new URL("../../../packages/core/migrations", import.meta.url),
);
/** The first migration of workspaces: existing items predate it. */
const WORKSPACES = /^\d{4}_visible_workspaces$/;

describe("item home workspace migration", () => {
  let database: TestDatabase;
  let folder: string;

  beforeAll(async () => {
    database = await createTestDatabase({ migrate: false });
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

  it("gives every existing item workspace 0 of its organization", async () => {
    const { db, pool } = database.client;
    await migrate(drizzle({ client: pool }), {
      migrationsFolder: folder,
      migrationsTable: "core_migrations",
      migrationsSchema: "drizzle",
    });
    // Several organizations, so each item must get its own one's workspace.
    await syncMultiTenant(db, true);
    const orgs = [randomUUID(), randomUUID(), randomUUID()];
    for (const [index, orgId] of orgs.entries()) {
      await withOrgContext(db, orgId, async (tx) => {
        await tx.execute(
          sql`insert into core.organization (org_id, slug, name) values (${orgId}, ${`org-${index}`}, ${`Org ${index}`})`,
        );
        // The last organization has no items. Each item has one history
        // row.
        if (index < 2) {
          await tx.execute(
            sql`insert into core.items (org_id, title)
                select ${orgId}::uuid, 'Item ' || n from generate_series(1, 3) n`,
          );
          await tx.execute(
            sql`insert into core.item_history (org_id, item_id, changes)
                select org_id, id, '{}'::jsonb from core.items`,
          );
        }
      });
    }

    await migrateCore(database.client);

    for (const [index, orgId] of orgs.entries()) {
      const rows = await withOrgContext(db, orgId, async (tx) => {
        await tx.execute(sql`select set_config('app.whole_org', 'on', true)`);
        return (
          await tx.execute<{ number: number | null }>(
            sql`select w.number
                  from core.items i
                  left join core.workspaces w
                    on w.org_id = i.org_id and w.id = i.workspace_id
                union all
                select w.number
                  from core.item_history h
                  left join core.workspaces w
                    on w.org_id = h.org_id and w.id = h.workspace_id`,
          )
        ).rows;
      });
      expect(rows).toEqual(index < 2 ? Array(6).fill({ number: 0 }) : []);
    }

    const { rows: columns } = await pool.query<{ is_nullable: string }>(
      `select is_nullable from information_schema.columns
        where table_schema = 'core' and table_name in ('items', 'item_history')
          and column_name = 'workspace_id'`,
    );
    expect(columns).toEqual([{ is_nullable: "NO" }, { is_nullable: "NO" }]);

    // Both item policies decide visibility through core.item_visible(),
    // with what it needs computed once per statement.
    const { rows: policies } = await pool.query<{
      polname: string;
      using: string;
    }>(
      `select polname, pg_get_expr(polqual, polrelid) as using
         from pg_policy
        where polname in ('items_current', 'item_history_current')
        order by polname`,
    );
    expect(policies.map((row) => row.polname)).toEqual([
      "item_history_current",
      "items_current",
    ]);
    for (const { using } of policies) {
      expect(using).toMatch(
        /item_visible\(.*\(\s*SELECT\s+(core\.)?item_scope\(\)/i,
      );
    }
  });
});
