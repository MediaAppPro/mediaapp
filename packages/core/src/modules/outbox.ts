import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import type { Transaction } from "../db/client.ts";
import { outbox } from "../db/schema.ts";
import type { EventEnvelope } from "./manifest.ts";

/** A job as it travels through the outbox and BullMQ. */
export interface QueuedJob {
  /** The job's id; stays the same when it is parked and queued again. */
  id: string;
  orgId: string;
  /** The job's key in its module's manifest, `<module-id>.<name>`. */
  name: string;
  data: unknown;
  /** When the job was first queued, ISO 8601 UTC, by `databaseNow`. */
  queuedAt: string;
  resumed: boolean;
  progress: unknown;
  /** For a `hold` job: when a user released it, ISO 8601 UTC. */
  releasedAt?: string;
  /** The id of the workspace it was queued in (`ctx.workspace`), if any. */
  workspaceId?: string;
}

interface OpenTransaction {
  tx: Transaction;
  orgId: string;
  /** Set when `work` ends, before the commit or the rollback. */
  ended: boolean;
}

const openTransaction = new AsyncLocalStorage<OpenTransaction>();

/**
 * Runs `work` with `tx` as the open transaction of the organization, so
 * `ctx.events.emit` and `ctx.queue().add` called from it write to the outbox
 * in that transaction. What `work` started and did not wait for finds no open
 * transaction once `work` has ended: by then the connection may be another
 * request's.
 */
export function inTransaction<T>(
  tx: Transaction,
  orgId: string,
  work: () => Promise<T>,
): Promise<T> {
  const open: OpenTransaction = { tx, orgId, ended: false };
  return openTransaction.run(open, async () => {
    try {
      return await work();
    } finally {
      open.ended = true;
    }
  });
}

/** The transaction `ctx.db.tx` has open for the organization, if any. */
export function currentTransaction(orgId: string): Transaction | undefined {
  const open = openTransaction.getStore();
  return open && !open.ended && open.orgId === orgId ? open.tx : undefined;
}

/**
 * PostgreSQL's clock at this moment. A job's `queuedAt` and `releasedAt` and a
 * module's `enabled_at` are compared with each other (see `jobDecision`), so
 * they all come from this one clock, not from each server's own.
 */
export async function databaseNow(tx: Transaction): Promise<Date> {
  const { rows } = await tx.execute<{ ms: number }>(
    sql`select extract(epoch from clock_timestamp()) * 1000 as ms`,
  );
  return new Date(Number(rows[0]?.ms));
}

/** Writes an event to the outbox in `tx`. */
export async function writeEvent(
  tx: Transaction,
  event: EventEnvelope,
): Promise<void> {
  await writeEvents(tx, [event]);
}

/** Writes events to the outbox in `tx`, in one statement. */
export async function writeEvents(
  tx: Transaction,
  events: readonly EventEnvelope[],
): Promise<void> {
  if (events.length === 0) return;
  await tx.insert(outbox).values(
    events.map((event) => ({
      id: event.id,
      orgId: event.orgId,
      kind: "event" as const,
      name: event.name,
      body: event,
    })),
  );
}

/**
 * Writes a job to the outbox in `tx`. Each write has its own outbox id, which
 * becomes the BullMQ job id, so a job queued again after parking is not taken
 * for a duplicate of its first run.
 */
export async function writeJob(tx: Transaction, job: QueuedJob): Promise<void> {
  await writeJobs(tx, [job]);
}

/**
 * How many jobs one statement writes: PostgreSQL limits its parameters, and
 * a change can concern any number of items.
 */
const JOBS_AT_ONCE = 1_000;

/** Writes jobs to the outbox in `tx`, as `writeJob`, in few statements. */
export async function writeJobs(
  tx: Transaction,
  jobs: readonly QueuedJob[],
): Promise<void> {
  for (let from = 0; from < jobs.length; from += JOBS_AT_ONCE) {
    await tx.insert(outbox).values(
      jobs.slice(from, from + JOBS_AT_ONCE).map((job) => ({
        id: randomUUID(),
        orgId: job.orgId,
        kind: "job" as const,
        name: job.name,
        body: job,
      })),
    );
  }
}

/** The module a job key belongs to: the part before the first dot. */
export function jobModule(name: string): string {
  const dot = name.indexOf(".");
  return dot === -1 ? "" : name.slice(0, dot);
}
