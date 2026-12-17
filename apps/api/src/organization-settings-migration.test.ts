// The organization settings migration gives every existing organization the
// time zone `UTC` and the default language `en` (#105, section 6).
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
  readOrganizationSettings,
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
/** The migration that adds the settings: existing organizations predate it. */
const SETTINGS = /^\d{4}_organization_settings$/;

describe("organization settings migration", () => {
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
    const first = journal.entries.findIndex(({ tag }) => SETTINGS.test(tag));
    if (first < 0) throw new Error("No organization settings migration.");
    journal.entries = journal.entries.slice(0, first);
    writeFileSync(journalPath, JSON.stringify(journal));
  });

  afterAll(async () => {
    rmSync(folder, { recursive: true, force: true });
    await database.drop();
  });

  it("gives every existing organization UTC and English", async () => {
    const { db, pool } = database.client;
    await migrate(drizzle({ client: pool }), {
      migrationsFolder: folder,
      migrationsTable: "core_migrations",
      migrationsSchema: "drizzle",
    });
    await syncMultiTenant(db, true);
    const orgs = [randomUUID(), randomUUID()];
    for (const [index, orgId] of orgs.entries()) {
      await withOrgContext(db, orgId, (tx) =>
        tx.execute(
          sql`insert into core.organization (org_id, slug, name) values (${orgId}, ${`org-${index}`}, ${`Org ${index}`})`,
        ),
      );
    }

    await migrateCore(database.client);

    for (const orgId of orgs) {
      expect(await readOrganizationSettings(db, orgId)).toEqual({
        timeZone: "UTC",
        defaultLanguage: "en",
      });
    }
    // The database refuses a language the app does not ship.
    const [orgId] = orgs;
    await expect(
      withOrgContext(db, orgId ?? "", (tx) =>
        tx.execute(
          sql`update core.organization set default_language = 'fr' where org_id = ${orgId}`,
        ),
      ),
    ).rejects.toThrow();
  });
});
