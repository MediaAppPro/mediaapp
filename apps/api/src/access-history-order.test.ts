// The access history is read in the order its rows were written (#157): rows
// of one transaction share their `at`, and their ids are random. The rows
// that existed before the ordering column keep the order they had.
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
  listAccessHistory,
  migrateCore,
  syncMultiTenant,
  teamHistory,
  withOrgContext,
} from "@mediaapp/core/host";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { type TestDatabase, createTestDatabase } from "./testing.ts";

const MIGRATIONS = fileURLToPath(
  new URL("../../../packages/core/migrations", import.meta.url),
);
/** The migration that adds the ordering column. */
const ORDER = /^\d{4}_access_history_order$/;

/** An id that sorts as `n` does. */
const idOf = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

describe("the order of the access history", () => {
  let database: TestDatabase;
  let folder: string;
  const orgA = randomUUID();
  const orgB = randomUUID();
  const owner = randomUUID();
  const team = randomUUID();

  const inOrg = <T extends Record<string, unknown>>(
    orgId: string,
    query: ReturnType<typeof sql>,
  ) =>
    withOrgContext(database.client.db, orgId, async (tx) => {
      await tx.execute(sql`select set_config('app.whole_org', 'on', true)`);
      return (await tx.execute<T>(query)).rows;
    });

  /** The table's policies, and whether they bind its owner too. */
  const protection = async () => {
    const { rows: policies } = await database.client.pool.query(
      `select policyname, permissive, roles::text, cmd, qual, with_check
         from pg_policies where schemaname = 'core' and tablename = 'access_history'
        order by policyname`,
    );
    const { rows: table } = await database.client.pool.query(
      `select relrowsecurity, relforcerowsecurity from pg_class
        where oid = 'core.access_history'::regclass`,
    );
    return { policies, table };
  };

  /** Writes one row per entry, each in a statement of its own. */
  const write = (
    orgId: string,
    entries: readonly { id: number; at?: string }[],
  ) =>
    withOrgContext(database.client.db, orgId, async (tx) => {
      for (const { id, at } of entries) {
        await tx.execute(
          sql`insert into core.access_history (id, org_id, at, subject_type, subject_id, change)
              values (${idOf(id)}, ${orgId}, coalesce(${at ?? null}::timestamptz, now()), 'team', ${team},
                      ${JSON.stringify({ action: "team.renamed", from: "", to: String(id) })}::jsonb)`,
        );
      }
    });

  const stored = async (orgId: string) =>
    (
      await inOrg<{ id: string }>(
        orgId,
        sql`select id from core.access_history order by seq`,
      )
    ).map(({ id }) => id);

  beforeAll(async () => {
    database = await createTestDatabase({ migrate: false });
    // Core's migrations up to the one before the ordering column.
    folder = mkdtempSync(join(tmpdir(), "mediaapp-migrations-"));
    cpSync(MIGRATIONS, folder, { recursive: true });
    const journalPath = join(folder, "meta", "_journal.json");
    const journal = JSON.parse(readFileSync(journalPath, "utf8")) as {
      entries: { tag: string }[];
    };
    const first = journal.entries.findIndex(({ tag }) => ORDER.test(tag));
    if (first < 0) throw new Error("No ordering migration.");
    journal.entries = journal.entries.slice(0, first);
    writeFileSync(journalPath, JSON.stringify(journal));
    await migrate(drizzle({ client: database.client.pool }), {
      migrationsFolder: folder,
      migrationsTable: "core_migrations",
      migrationsSchema: "drizzle",
    });
    await syncMultiTenant(database.client.db, true);
    await database.client.pool.query(
      `insert into auth.user (id, name, email, email_verified)
       values ($1, 'Owner', 'owner@example.com', true)`,
      [owner],
    );
    for (const [orgId, slug] of [
      [orgA, "alpha"],
      [orgB, "beta"],
    ] as const) {
      await inOrg(
        orgId,
        sql`insert into core.organization (org_id, slug, name) values (${orgId}, ${slug}, ${slug})`,
      );
      await inOrg(
        orgId,
        sql`insert into core.membership (org_id, user_id, role) values (${orgId}, ${owner}, 'owner')`,
      );
    }
    await inOrg(
      orgA,
      sql`insert into core.team (id, org_id, name, name_key) values (${team}, ${orgA}, 'Editors', 'editors')`,
    );
  });

  afterAll(async () => {
    rmSync(folder, { recursive: true, force: true });
    await database.drop();
  });

  it("numbers existing rows by time, then id, and leaves the policies alone", async () => {
    const early = "2026-12-01T10:00:00Z";
    const late = "2026-12-02T10:00:00Z";
    // Written in another order than they are shown in.
    await write(orgA, [
      { id: 4, at: late },
      { id: 2, at: early },
      { id: 3, at: late },
      { id: 1, at: early },
    ]);
    await write(orgB, [
      { id: 6, at: late },
      { id: 5, at: early },
    ]);
    const before = await protection();
    expect(before.table).toEqual([
      { relrowsecurity: true, relforcerowsecurity: true },
    ]);

    await migrateCore(database.client);

    expect(await stored(orgA)).toEqual([1, 2, 3, 4].map(idOf));
    expect(await stored(orgB)).toEqual([5, 6].map(idOf));
    expect(await protection()).toEqual(before);
    // The next row follows every existing one.
    await write(orgA, [{ id: 0 }]);
    expect(await stored(orgA)).toEqual([1, 2, 3, 4, 0].map(idOf));
  });

  it("returns the rows of one transaction in the order they were written, page by page", async () => {
    // Ids that fall and rise, so no order by id is the order of writing;
    // the last row also carries an earlier time than the others.
    const ids = [30, 20, 40, 10, 50];
    await write(orgA, [
      ...ids.map((id) => ({ id })),
      { id: 25, at: "2026-12-03T10:00:00Z" },
    ]);
    const expected = [25, ...[...ids].reverse(), 0, 4, 3, 2, 1].map(idOf);
    const { db } = database.client;
    for (const read of [
      (page: { cursor?: string; limit: number }) =>
        listAccessHistory(db, orgA, owner, page),
      (page: { cursor?: string; limit: number }) =>
        teamHistory(db, orgA, owner, team, page),
    ]) {
      const whole = await read({ limit: 100 });
      expect(whole.entries.map(({ id }) => id)).toEqual(expected);
      expect(whole.nextCursor).toBeNull();
      const paged: string[] = [];
      let cursor: string | null = null;
      do {
        const page: { entries: { id: string }[]; nextCursor: string | null } =
          await read({ limit: 2, ...(cursor ? { cursor } : {}) });
        paged.push(...page.entries.map(({ id }) => id));
        cursor = page.nextCursor;
      } while (cursor && paged.length < 50);
      expect(paged).toEqual(expected);
    }
  });
});
