import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import type { DatabaseClient } from "./client.ts";

const MIGRATIONS = fileURLToPath(new URL("../../migrations", import.meta.url));

/** Any fixed number; it only has to be the same for every instance. */
const MIGRATION_LOCK = 4_712_001;

/**
 * Applies core's migrations. An advisory lock makes concurrent callers (several
 * API instances, or test files running in parallel) apply them one at a time.
 */
export async function migrateCore({ pool }: DatabaseClient): Promise<void> {
  const connection = await pool.connect();
  try {
    await connection.query("select pg_advisory_lock($1)", [MIGRATION_LOCK]);
    await migrate(drizzle({ client: connection }), {
      migrationsFolder: MIGRATIONS,
      migrationsTable: "core_migrations",
      migrationsSchema: "drizzle",
    });
  } finally {
    await connection
      .query("select pg_advisory_unlock($1)", [MIGRATION_LOCK])
      .catch(() => undefined);
    connection.release();
  }
}
