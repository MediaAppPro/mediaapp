import { sql } from "drizzle-orm";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import pg from "pg";

export type Database = NodePgDatabase;
export type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];

export interface DatabaseOptions {
  url: string;
  /** Maximum connections in the pool. */
  max?: number;
}

export interface DatabaseClient {
  pool: pg.Pool;
  db: Database;
  close(): Promise<void>;
}

export function createDatabase({
  url,
  max = 10,
}: DatabaseOptions): DatabaseClient {
  const pool = new pg.Pool({ connectionString: url, max });
  return { pool, db: drizzle({ client: pool }), close: () => pool.end() };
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
