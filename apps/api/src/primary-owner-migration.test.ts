// The primary owner migration makes one owner of every existing organization
// its primary owner: the one with the earliest membership, and of two at the
// same moment the one with the lowest id (#176).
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
/** The migration that adds the mark: existing organizations predate it. */
const PRIMARY = /^\d{4}_primary_owner$/;

describe("primary owner migration", () => {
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
    const first = journal.entries.findIndex(({ tag }) => PRIMARY.test(tag));
    if (first < 0) throw new Error("No primary owner migration.");
    journal.entries = journal.entries.slice(0, first);
    writeFileSync(journalPath, JSON.stringify(journal));
  });

  afterAll(async () => {
    rmSync(folder, { recursive: true, force: true });
    await database.drop();
  });

  it("chooses the owner who joined first, then the lowest id", async () => {
    const { db, pool } = database.client;
    await migrate(drizzle({ client: pool }), {
      migrationsFolder: folder,
      migrationsTable: "core_migrations",
      migrationsSchema: "drizzle",
    });
    await syncMultiTenant(db, true);
    const [low, high, admin] = [randomUUID(), randomUUID(), randomUUID()].sort(
      (a, b) => (a < b ? -1 : 1),
    ) as [string, string, string];
    for (const id of [low, high, admin]) {
      await db.execute(
        sql`insert into auth.user (id, name, email, email_verified) values (${id}, 'Person', ${`${id}@example.com`}, true)`,
      );
    }
    const early = "2026-11-01T10:00:00Z";
    const late = "2026-12-01T10:00:00Z";
    const cases: {
      members: [id: string, role: string, joined: string][];
      expected: string[];
    }[] = [
      // Not the admin, who joined before every owner.
      {
        members: [
          [admin, "admin", "2026-10-01T10:00:00Z"],
          [low, "owner", late],
          [high, "owner", early],
        ],
        expected: [high],
      },
      {
        members: [
          [high, "owner", early],
          [low, "owner", early],
        ],
        expected: [low],
      },
      { members: [[high, "owner", late]], expected: [high] },
      // Left with no owner before the database kept one: nobody to choose.
      { members: [[admin, "admin", early]], expected: [] },
    ];
    const orgs: string[] = [];
    for (const [index, { members }] of cases.entries()) {
      const orgId = randomUUID();
      orgs.push(orgId);
      await withOrgContext(db, orgId, async (tx) => {
        await tx.execute(
          sql`insert into core.organization (org_id, slug, name) values (${orgId}, ${`org-${index}`}, 'Org')`,
        );
        for (const [id, role, joined] of members) {
          await tx.execute(
            sql`insert into core.membership (org_id, user_id, role, created_at) values (${orgId}, ${id}, ${role}, ${joined})`,
          );
        }
      });
    }

    await migrateCore(database.client);

    for (const [index, { expected }] of cases.entries()) {
      const { rows } = await withOrgContext(db, orgs[index] ?? "", (tx) =>
        tx.execute<{ user_id: string }>(
          sql`select user_id from core.membership where primary_owner`,
        ),
      );
      expect(rows.map((row) => row.user_id)).toEqual(expected);
    }
    // The policies hold again: without a context, nothing is seen.
    const { rows } = await db.execute(sql`select 1 from core.organization`);
    expect(rows).toEqual([]);
  });
});
