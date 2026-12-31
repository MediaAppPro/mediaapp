// The notification rules migration keeps what people chose before there were
// channels: every choice was about the inbox, and still is (#202).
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
  createModuleRegistry,
  defineModule,
  listNotificationSettings,
  migrateCore,
  syncMultiTenant,
  withOrgContext,
} from "@mediaapp/core/host";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import {
  type TestDatabase,
  createTestDatabase,
  insertBareOrganization,
  testKind,
} from "./testing.ts";

const MIGRATIONS = fileURLToPath(
  new URL("../../../packages/core/migrations", import.meta.url),
);
/** The migration that adds the channels: the choices here predate it. */
const RULES = /^\d{4}_notification_rules$/;

const projects = defineModule({
  id: "projects",
  notifications: {
    task_assigned: { default: "on", scope: "organization", kind: testKind },
    task_changed: { default: "off", scope: "organization", kind: testKind },
    task_done: { default: "on", scope: "organization", kind: testKind },
  },
});

describe("notification rules migration", () => {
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
    const first = journal.entries.findIndex(({ tag }) => RULES.test(tag));
    if (first < 0) throw new Error("No notification rules migration.");
    journal.entries = journal.entries.slice(0, first);
    writeFileSync(journalPath, JSON.stringify(journal));
  });

  afterAll(async () => {
    rmSync(folder, { recursive: true, force: true });
    await database.drop();
  });

  it("keeps the inbox choices people made", async () => {
    const { db, pool } = database.client;
    await migrate(drizzle({ client: pool }), {
      migrationsFolder: folder,
      migrationsTable: "core_migrations",
      migrationsSchema: "drizzle",
    });
    await syncMultiTenant(db, true);
    const people: { orgId: string; userId: string }[] = [];
    for (const slug of ["alpha", "beta"]) {
      const orgId = randomUUID();
      const userId = await withOrgContext(db, orgId, async (tx) => {
        const owner = await insertBareOrganization(tx, orgId, slug);
        await tx.execute(
          sql`insert into core.organization_module (org_id, module_id, enabled) values (${orgId}, 'projects', true)`,
        );
        await tx.execute(sql`select set_config('app.user_id', ${owner}, true)`);
        // Beta's owner chose the opposite of Alpha's.
        await tx.execute(
          sql`insert into core.notification_preferences (org_id, user_id, type, enabled)
              values (${orgId}, ${owner}, 'projects.task_assigned', ${slug === "beta"}),
                     (${orgId}, ${owner}, 'projects.task_changed', ${slug === "alpha"})`,
        );
        return owner;
      });
      people.push({ orgId, userId });
    }

    await migrateCore(database.client);

    const registry = createModuleRegistry([projects]);
    const email = { enabled: false, fixed: false };
    for (const [index, person] of people.entries()) {
      const alpha = index === 0;
      const { types, emailFrequency } = await listNotificationSettings(
        db,
        registry,
        person,
      );
      expect(emailFrequency).toBe("each");
      expect(
        types
          .filter(({ moduleId }) => moduleId === "projects")
          .map(({ type, settings }) => [type, settings]),
      ).toEqual([
        [
          "projects.task_assigned",
          { inbox: { enabled: !alpha, fixed: false }, email },
        ],
        [
          "projects.task_changed",
          { inbox: { enabled: alpha, fixed: false }, email },
        ],
        // Not chosen: what the module declared.
        [
          "projects.task_done",
          { inbox: { enabled: true, fixed: false }, email },
        ],
      ]);
      const { rows } = await withOrgContext(db, person.orgId, async (tx) => {
        await tx.execute(
          sql`select set_config('app.user_id', ${person.userId}, true)`,
        );
        return tx.execute(
          sql`select distinct channel from core.notification_preferences`,
        );
      });
      expect(rows).toEqual([{ channel: "inbox" }]);
    }
    // The policies hold again: without a context, nothing is seen.
    const { rows } = await db.execute(
      sql`select 1 from core.notification_preferences`,
    );
    expect(rows).toEqual([]);
  });
});
