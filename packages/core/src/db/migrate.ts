import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { moduleSchemaName } from "../modules/schema-name.ts";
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
    // A migration may run longer than an application transaction may.
    await connection.query(
      "set transaction_timeout = 0; set idle_in_transaction_session_timeout = 0",
    );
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
    // Back to the pool's timeouts before the connection is reused.
    await connection
      .query(
        "reset transaction_timeout; reset idle_in_transaction_session_timeout",
      )
      .catch(() => undefined);
    connection.release();
  }
}

/**
 * Creates the PostgreSQL schema of every installed module, enabled or not
 * (module contract, sections 7 and 11). Safe to run on every startup.
 */
export async function createModuleSchemas(
  { pool }: DatabaseClient,
  moduleIds: readonly string[],
): Promise<void> {
  for (const id of moduleIds) {
    // The name comes from a validated module id, so it never needs quoting
    // beyond the double quotes here.
    await pool.query(`create schema if not exists "${moduleSchemaName(id)}"`);
  }
}
