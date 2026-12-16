import { and, eq, inArray, lte, sql } from "drizzle-orm";
import { type Transaction, withOrgContext } from "../db/client.ts";
import { parkedJob } from "../db/schema.ts";
import { CoreError } from "../errors.ts";
import type { MembershipServices } from "../organizations/organizations.ts";
import { enabledSince, isModuleEnabled } from "./enabled.ts";
import type { Duration, JobDefinition, WhenDisabled } from "./manifest.ts";
import { type QueuedJob, databaseNow, writeJob } from "./outbox.ts";

const UNIT_MS = { s: 1_000, m: 60_000, h: 3_600_000, d: 86_400_000 } as const;

/** A duration such as `"7d"` in milliseconds. */
export function durationMs(duration: Duration): number {
  const unit = duration.slice(-1) as keyof typeof UNIT_MS;
  return Number(duration.slice(0, -1)) * UNIT_MS[unit];
}

/** What the worker does with a job it is about to run. */
export type JobDecision = "run" | "park" | "drop";

/** When an `expire` job is dropped: `expireAfter` from when it was queued. */
function expiryOf(job: QueuedJob, definition: JobDefinition): Date | null {
  return definition.whenDisabled === "expire"
    ? new Date(Date.parse(job.queuedAt) + durationMs(definition.expireAfter))
    : null;
}

/**
 * Applies a job's `whenDisabled` where the worker is about to run it (module
 * contract, section 8). A disabled module's job is parked. Otherwise a `hold`
 * or `expire` job is checked against when the module was last turned on: a
 * later time means the module was off at some moment since the job was
 * queued, even if the worker never saw it then. Such a `hold` job is parked
 * unless a user released it after that moment, and such an `expire` job is
 * dropped if the module came back on only after its `expireAfter` had
 * passed. A `resume` job runs whenever the module is on.
 */
export async function jobDecision(
  services: MembershipServices,
  moduleId: string,
  job: QueuedJob,
  definition: JobDefinition,
): Promise<JobDecision> {
  const policy = definition.whenDisabled;
  if (policy === "resume") {
    return (await isModuleEnabled(services, job.orgId, moduleId))
      ? "run"
      : "park";
  }
  // Read from PostgreSQL, not the cache, which does not keep the time.
  const since = await enabledSince(services.db, job.orgId, moduleId);
  if (!since) return "park";
  const from = Date.parse(
    policy === "hold" ? (job.releasedAt ?? job.queuedAt) : job.queuedAt,
  );
  if (since.getTime() <= from) return "run";
  if (policy === "hold") return "park";
  // Back on in time, it runs, however late the worker picks it up.
  const expiresAt = expiryOf(job, definition);
  return expiresAt && expiresAt.getTime() <= since.getTime() ? "drop" : "run";
}

/**
 * Keeps a job whose module was disabled when it was due to run (module
 * contract, section 8). An `expire` job counts its `expireAfter` from when
 * it was first queued.
 */
export async function parkJob(
  services: MembershipServices,
  moduleId: string,
  job: QueuedJob,
  definition: JobDefinition,
  progress: unknown,
): Promise<void> {
  const expiresAt = expiryOf(job, definition);
  await withOrgContext(services.db, job.orgId, (tx) =>
    tx
      .insert(parkedJob)
      .values({
        id: job.id,
        orgId: job.orgId,
        moduleId,
        name: job.name,
        policy: definition.whenDisabled,
        data: job.data ?? null,
        progress: progress ?? null,
        workspaceId: job.workspaceId ?? null,
        queuedAt: new Date(job.queuedAt),
        expiresAt,
      })
      // A retry of the same run may park it twice.
      .onConflictDoNothing(),
  );
}

type ParkedRow = typeof parkedJob.$inferSelect;

/**
 * Moves parked jobs back to the outbox, to run with their progress. Held
 * jobs are marked as released by a user at this moment.
 */
async function requeue(tx: Transaction, rows: readonly ParkedRow[]) {
  if (rows.length === 0) return;
  const now = (await databaseNow(tx)).toISOString();
  for (const row of rows) {
    await writeJob(tx, {
      id: row.id,
      orgId: row.orgId,
      name: row.name,
      data: row.data,
      queuedAt: row.queuedAt.toISOString(),
      resumed: true,
      progress: row.progress,
      ...(row.policy === "hold" ? { releasedAt: now } : {}),
      ...(row.workspaceId ? { workspaceId: row.workspaceId } : {}),
    });
  }
  await tx.delete(parkedJob).where(
    inArray(
      parkedJob.id,
      rows.map((row) => row.id),
    ),
  );
}

/**
 * Called in the transaction that enables a module: drops `expire` jobs whose
 * time has passed, and queues `resume` jobs and the remaining `expire` jobs
 * again. `hold` jobs wait for a user.
 */
export async function requeueParkedJobs(
  tx: Transaction,
  orgId: string,
  moduleId: string,
): Promise<void> {
  const ofModule = and(
    eq(parkedJob.orgId, orgId),
    eq(parkedJob.moduleId, moduleId),
  );
  await tx
    .delete(parkedJob)
    .where(
      and(
        ofModule,
        eq(parkedJob.policy, "expire"),
        lte(parkedJob.expiresAt, sql`now()`),
      ),
    );
  const rows = await tx
    .select()
    .from(parkedJob)
    .where(and(ofModule, inArray(parkedJob.policy, ["expire", "resume"])))
    .for("update");
  await requeue(tx, rows);
}

/** Which held jobs a release or discard applies to; all when omitted. */
function heldJobs(orgId: string, moduleId: string, ids?: readonly string[]) {
  return and(
    eq(parkedJob.orgId, orgId),
    eq(parkedJob.moduleId, moduleId),
    eq(parkedJob.policy, "hold"),
    ids ? inArray(parkedJob.id, [...ids]) : undefined,
  );
}

/**
 * Runs held jobs, the explicit user decision a `hold` job waits for. The
 * module must be enabled. Returns how many were released.
 */
export async function releaseParkedJobs(
  services: MembershipServices,
  orgId: string,
  moduleId: string,
  ids?: readonly string[],
): Promise<number> {
  if (!(await isModuleEnabled(services, orgId, moduleId))) {
    throw new CoreError("error.module.disabled", 403, { moduleId });
  }
  return withOrgContext(services.db, orgId, async (tx) => {
    const rows = await tx
      .select()
      .from(parkedJob)
      .where(heldJobs(orgId, moduleId, ids))
      .for("update");
    await requeue(tx, rows);
    return rows.length;
  });
}

/** Deletes held jobs without running them. Returns how many were deleted. */
export async function discardParkedJobs(
  services: MembershipServices,
  orgId: string,
  moduleId: string,
  ids?: readonly string[],
): Promise<number> {
  const deleted = await withOrgContext(services.db, orgId, (tx) =>
    tx
      .delete(parkedJob)
      .where(heldJobs(orgId, moduleId, ids))
      .returning({ id: parkedJob.id }),
  );
  return deleted.length;
}

/**
 * The pending work of a disabled module, by policy, to show before and after
 * disabling it (module contract, section 7). Expired jobs are not counted.
 */
export async function countParkedJobs(
  services: MembershipServices,
  orgId: string,
  moduleId: string,
): Promise<Record<WhenDisabled, number>> {
  const rows = await withOrgContext(services.db, orgId, (tx) =>
    tx
      .select({ policy: parkedJob.policy, count: sql<number>`count(*)::int` })
      .from(parkedJob)
      .where(
        and(
          eq(parkedJob.orgId, orgId),
          eq(parkedJob.moduleId, moduleId),
          sql`(${parkedJob.expiresAt} is null or ${parkedJob.expiresAt} > now())`,
        ),
      )
      .groupBy(parkedJob.policy),
  );
  const counts: Record<WhenDisabled, number> = {
    expire: 0,
    resume: 0,
    hold: 0,
  };
  for (const row of rows) counts[row.policy] = row.count;
  return counts;
}
