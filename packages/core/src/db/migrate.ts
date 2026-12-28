import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import type { PoolClient } from "pg";
import type { ModuleManifest } from "../modules/manifest.ts";
import { moduleSchemaName } from "../modules/schema-name.ts";
import type { DatabaseClient } from "./client.ts";
import {
  CORE_WORKSPACE_POLICY_EXEMPT,
  workspacePolicyProblems,
  workspaceTablePolicies,
} from "./workspace-policy.ts";

const MIGRATIONS = fileURLToPath(new URL("../../migrations", import.meta.url));

/** The views core itself publishes to modules (module contract, section 11). */
const CORE_VIEWS: readonly string[] = ["items_view"];

/** Any fixed number; it only has to be the same for every instance. */
const MIGRATION_LOCK = 4_712_001;

/** Thrown when a module's migrations fail or leave its schema breaking the data rules. */
export class ModuleMigrationError extends Error {
  override name = "ModuleMigrationError";
}

/**
 * Runs `work` on one connection holding the migration lock, so concurrent
 * callers (several API instances, or test files running in parallel) migrate
 * one at a time.
 */
async function withMigrationLock(
  { pool }: DatabaseClient,
  work: (connection: PoolClient) => Promise<void>,
): Promise<void> {
  const connection = await pool.connect();
  try {
    // A migration may run longer than an application transaction may.
    await connection.query(
      "set transaction_timeout = 0; set idle_in_transaction_session_timeout = 0",
    );
    await connection.query("select pg_advisory_lock($1)", [MIGRATION_LOCK]);
    await work(connection);
  } finally {
    await connection
      .query("select pg_advisory_unlock($1)", [MIGRATION_LOCK])
      .catch(() => undefined);
    // Back to the pool's settings before the connection is reused.
    await connection
      .query(
        "reset transaction_timeout; reset idle_in_transaction_session_timeout; reset search_path",
      )
      .catch(() => undefined);
    connection.release();
  }
}

/** Thrown at startup when one of core's own tables breaks the data rules. */
export class CoreSchemaError extends Error {
  override name = "CoreSchemaError";
}

/**
 * Applies core's migrations, then checks core's workspace-level tables as
 * module tables are checked: every table with a `workspace_id` column needs
 * the agreed form in its policy, except the few listed, with their reasons,
 * in `CORE_WORKSPACE_POLICY_EXEMPT`. Throws `CoreSchemaError` naming the
 * tables otherwise. Core's own published view, of items, is checked as a
 * module's are.
 */
export async function migrateCore(database: DatabaseClient): Promise<void> {
  await withMigrationLock(database, async (connection) => {
    await migrate(drizzle({ client: connection }), {
      migrationsFolder: MIGRATIONS,
      migrationsTable: "core_migrations",
      migrationsSchema: "drizzle",
    });
    const problems = workspacePolicyProblems(
      "core",
      await workspaceTablePolicies(connection, "core"),
      { exempt: CORE_WORKSPACE_POLICY_EXEMPT, allowEscape: true },
    );
    if (problems.length > 0) {
      throw new CoreSchemaError(
        `core breaks the data rules (module contract, section 20):\n${problems.join("\n")}`,
      );
    }
    const views = await viewProblems(connection, "core", CORE_VIEWS);
    if (views.length > 0) {
      throw new CoreSchemaError(
        `core breaks the rules of published views (module contract, section 10):\n${views.join("\n")}`,
      );
    }
  });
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

/**
 * Creates each installed module's schema and applies its pending migrations,
 * enabled or not, in installation order (module contract, sections 7 and 11).
 * Then checks that every table in the schema has an `org_id` column and
 * Row-Level Security enabled and forced, and that every table with a
 * `workspace_id` column has the agreed form in its policy (section 20); and
 * that every view the module publishes exists, runs with its reader's rights
 * and exposes `org_id` (section 10). Throws `ModuleMigrationError`, naming
 * the module and the tables or views, on the first failing module.
 */
export async function migrateModules(
  database: DatabaseClient,
  manifests: readonly Pick<ModuleManifest, "id" | "migrations" | "publishes">[],
): Promise<void> {
  await withMigrationLock(database, async (connection) => {
    for (const { id, migrations, publishes = [] } of manifests) {
      const schema = moduleSchemaName(id);
      await connection.query(`create schema if not exists "${schema}"`);
      if (migrations) {
        try {
          // An unqualified name lands in the module's own schema.
          await connection.query(`set search_path to "${schema}", public`);
          await migrate(drizzle({ client: connection }), {
            migrationsFolder: fileURLToPath(migrations),
            migrationsTable: `${schema}_migrations`,
            migrationsSchema: "drizzle",
          });
        } catch (error) {
          throw new ModuleMigrationError(
            `module "${id}": migrations failed: ${error instanceof Error ? error.message : String(error)}`,
            { cause: error },
          );
        } finally {
          await connection.query("reset search_path");
        }
      }
      const problems = await schemaProblems(connection, schema);
      if (problems.length > 0) {
        throw new ModuleMigrationError(
          `module "${id}" breaks the data rules (module contract, section 12):\n${problems.join("\n")}`,
        );
      }
      const views = await viewProblems(connection, schema, publishes);
      if (views.length > 0) {
        throw new ModuleMigrationError(
          `module "${id}" breaks the rules of published views (module contract, section 10):\n${views.join("\n")}`,
        );
      }
    }
  });
}

/**
 * Tables in `schema` without `org_id`, without Row-Level Security enabled and
 * forced, or with a `workspace_id` column and a policy without the agreed
 * form.
 */
async function schemaProblems(
  connection: PoolClient,
  schema: string,
): Promise<string[]> {
  const { rows } = await connection.query<{
    name: string;
    rls: boolean;
    forced: boolean;
    orgId: boolean;
  }>(
    `select c.relname as name,
            c.relrowsecurity as rls,
            c.relforcerowsecurity as forced,
            exists (
              select 1 from pg_attribute a
              where a.attrelid = c.oid and a.attname = 'org_id'
                and a.attnum > 0 and not a.attisdropped
            ) as "orgId"
       from pg_class c
       join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = $1
        and c.relkind in ('r', 'p')
      order by c.relname`,
    [schema],
  );
  const problems: string[] = [];
  for (const table of rows) {
    const at = `table "${schema}"."${table.name}"`;
    if (!table.orgId) problems.push(`${at} has no org_id column`);
    if (!table.rls) problems.push(`${at} does not enable row level security`);
    else if (!table.forced) {
      problems.push(`${at} does not force row level security`);
    }
  }
  problems.push(
    ...workspacePolicyProblems(
      schema,
      await workspaceTablePolicies(connection, schema),
    ),
  );
  return problems;
}

/**
 * The published views of `schema` that do not exist, do not have
 * `security_invoker` on, so that Row-Level Security would apply to their
 * owner and not to whoever reads them, or have no `org_id` column.
 */
async function viewProblems(
  connection: PoolClient,
  schema: string,
  views: readonly string[],
): Promise<string[]> {
  if (views.length === 0) return [];
  // The option is stored as it was written (`true`, `on`, `1`), so
  // PostgreSQL reads it back as a boolean.
  const { rows } = await connection.query<{
    name: string;
    invoker: boolean;
    orgId: boolean;
  }>(
    `select c.relname as name,
            coalesce((
              select o.option_value::boolean
                from pg_options_to_table(c.reloptions) o
               where o.option_name = 'security_invoker'
            ), false) as invoker,
            exists (
              select 1 from pg_attribute a
              where a.attrelid = c.oid and a.attname = 'org_id'
                and a.attnum > 0 and not a.attisdropped
            ) as "orgId"
       from pg_class c
       join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = $1
        and c.relkind = 'v'
        and c.relname = any ($2::text[])`,
    [schema, views],
  );
  const found = new Map(rows.map((row) => [row.name, row]));
  return views.flatMap((name) => {
    const at = `view "${schema}"."${name}"`;
    const view = found.get(name);
    if (!view) return [`${at} is published but does not exist`];
    return [
      ...(view.invoker ? [] : [`${at} does not have security_invoker = true`]),
      ...(view.orgId ? [] : [`${at} does not expose org_id`]),
    ];
  });
}
