import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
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
  /** When the job was first queued, ISO 8601 UTC. */
  queuedAt: string;
  resumed: boolean;
  progress: unknown;
}

interface OpenTransaction {
  tx: Transaction;
  orgId: string;
}

const openTransaction = new AsyncLocalStorage<OpenTransaction>();

/**
 * Runs `work` with `tx` as the open transaction of the organization, so
 * `ctx.events.emit` and `ctx.queue().add` called from it write to the outbox
 * in that transaction.
 */
export function inTransaction<T>(
  tx: Transaction,
  orgId: string,
  work: () => Promise<T>,
): Promise<T> {
  return openTransaction.run({ tx, orgId }, work);
}

/** The transaction `ctx.db.tx` has open for the organization, if any. */
export function currentTransaction(orgId: string): Transaction | undefined {
  const open = openTransaction.getStore();
  return open?.orgId === orgId ? open.tx : undefined;
}

/** Writes an event to the outbox in `tx`. */
export async function writeEvent(
  tx: Transaction,
  event: EventEnvelope,
): Promise<void> {
  await tx.insert(outbox).values({
    id: event.id,
    orgId: event.orgId,
    kind: "event",
    name: event.name,
    body: event,
  });
}

/**
 * Writes a job to the outbox in `tx`. Each write has its own outbox id, which
 * becomes the BullMQ job id, so a job queued again after parking is not taken
 * for a duplicate of its first run.
 */
export async function writeJob(tx: Transaction, job: QueuedJob): Promise<void> {
  await tx.insert(outbox).values({
    id: randomUUID(),
    orgId: job.orgId,
    kind: "job",
    name: job.name,
    body: job,
  });
}

/** The module a job key belongs to: the part before the first dot. */
export function jobModule(name: string): string {
  const dot = name.indexOf(".");
  return dot === -1 ? "" : name.slice(0, dot);
}
