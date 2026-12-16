import { sql } from "drizzle-orm";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import pg from "pg";

export type Database = NodePgDatabase;
export type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];

export interface DatabaseOptions {
  url: string;
  /** Maximum connections in the pool. */
  max?: number;
  /**
   * PostgreSQL ends any transaction open longer than this
   * (`transaction_timeout`). Transactions are meant to be short (module
   * contract, section 6). 0 turns it off.
   */
  transactionTimeoutMs?: number;
  /**
   * PostgreSQL ends a session that sits idle inside a transaction longer than
   * this (`idle_in_transaction_session_timeout`). 0 turns it off.
   */
  idleInTransactionTimeoutMs?: number;
  /**
   * Called when PostgreSQL closes a pooled connection, for example when a
   * transaction guard ends it. The pool drops the connection and opens a new
   * one when needed.
   */
  onConnectionError?: (error: Error) => void;
}

/** The default transaction guards, in milliseconds. */
export const TRANSACTION_TIMEOUT_MS = 10_000;
export const IDLE_IN_TRANSACTION_TIMEOUT_MS = 5_000;

export interface DatabaseClient {
  pool: pg.Pool;
  db: Database;
  close(): Promise<void>;
}

export function createDatabase({
  url,
  max = 10,
  transactionTimeoutMs = TRANSACTION_TIMEOUT_MS,
  idleInTransactionTimeoutMs = IDLE_IN_TRANSACTION_TIMEOUT_MS,
  onConnectionError = () => undefined,
}: DatabaseOptions): DatabaseClient {
  // Set on every connection when it opens, so no transaction can escape them.
  const options = [
    `-c transaction_timeout=${Math.trunc(transactionTimeoutMs)}`,
    `-c idle_in_transaction_session_timeout=${Math.trunc(idleInTransactionTimeoutMs)}`,
  ].join(" ");
  const pool = new pg.Pool({ connectionString: url, max, options });
  // Without listeners, a connection the server closes (idle in the pool, or
  // checked out when a transaction guard ends it) would raise an unhandled
  // error and stop the process. The query in progress still fails.
  pool.on("error", onConnectionError);
  pool.on("connect", (client) => client.on("error", onConnectionError));
  return { pool, db: drizzle({ client: pool }), close: () => pool.end() };
}

/**
 * The oldest PostgreSQL the API runs on. Version 17 added
 * `transaction_timeout`, which every pooled connection sets.
 */
export const MINIMUM_POSTGRES_VERSION = 17;

/** Thrown at startup when PostgreSQL is too old. */
export class DatabaseVersionError extends Error {
  override name = "DatabaseVersionError";
}

/**
 * The problem with a server version, given as `server_version_num` (for
 * example 170004 for 17.4), or undefined when it is new enough.
 */
export function postgresVersionProblem(
  versionNum: number,
  version = String(versionNum),
): string | undefined {
  const major = Math.floor(versionNum / 10_000);
  if (major >= MINIMUM_POSTGRES_VERSION) return undefined;
  return `PostgreSQL ${MINIMUM_POSTGRES_VERSION} or later is required; the database at DATABASE_URL runs PostgreSQL ${version}. Upgrade PostgreSQL and start the API again.`;
}

/**
 * Refuses to go on with a PostgreSQL older than the minimum. It uses a plain
 * connection, because the pool's connection options are refused by older
 * servers before any query could report the version.
 */
export async function checkPostgresVersion(url: string): Promise<void> {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    const { rows } = await client.query<{ num: string; version: string }>(
      "select current_setting('server_version_num') as num, current_setting('server_version') as version",
    );
    const row = rows[0];
    const problem = row && postgresVersionProblem(Number(row.num), row.version);
    if (problem) throw new DatabaseVersionError(problem);
  } finally {
    await client.end();
  }
}

/**
 * Runs `work` in a transaction scoped to one organization. The setting is
 * local to the transaction, so it is gone when the connection returns to the
 * pool and Row-Level Security policies see no organization outside it.
 */
export function withOrgContext<T>(
  db: Database,
  orgId: string,
  work: (tx: Transaction) => Promise<T>,
): Promise<T> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`select set_config('app.org_id', ${orgId}, true)`);
    return work(tx);
  });
}

/**
 * Who a transaction acts for (module contract, section 20): one user, whose
 * workspaces `core.visible_workspaces()` then lists, or the whole
 * organization, as event handlers and jobs do.
 */
export type TransactionActor = { userId: string } | "whole-organization";

/**
 * Runs `work` in a transaction scoped to one organization and acting for
 * `actor`: it sets `app.org_id` and either `app.user_id` or `app.whole_org`,
 * in one statement. Every setting is local to the transaction, so none of
 * them is left on the connection when it returns to the pool.
 */
export function withActorContext<T>(
  db: Database,
  orgId: string,
  actor: TransactionActor,
  work: (tx: Transaction) => Promise<T>,
): Promise<T> {
  return db.transaction(async (tx) => {
    await tx.execute(
      actor === "whole-organization"
        ? sql`select set_config('app.org_id', ${orgId}, true), set_config('app.whole_org', 'on', true)`
        : sql`select set_config('app.org_id', ${orgId}, true), set_config('app.user_id', ${actor.userId}, true)`,
    );
    return work(tx);
  });
}
