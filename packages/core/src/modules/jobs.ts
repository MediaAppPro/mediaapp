import { and, eq, inArray, lte, sql } from "drizzle-orm";
import { type Transaction, withOrgContext } from "../db/client.ts";
import { parkedJob } from "../db/schema.ts";
import { CoreError } from "../errors.ts";
import type { MembershipServices } from "../organizations/organizations.ts";
import { isModuleEnabled } from "./enabled.ts";
import type { Duration, JobDefinition, WhenDisabled } from "./manifest.ts";
import { type QueuedJob, writeJob } from "./outbox.ts";

const UNIT_MS = { s: 1_000, m: 60_000, h: 3_600_000, d: 86_400_000 } as const;

/** A duration such as `"7d"` in milliseconds. */
export function durationMs(duration: Duration): number {
  const unit = duration.slice(-1) as keyof typeof UNIT_MS;
  return Number(duration.slice(0, -1)) * UNIT_MS[unit];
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
  const expiresAt =
    definition.whenDisabled === "expire"
      ? new Date(Date.parse(job.queuedAt) + durationMs(definition.expireAfter))
      : null;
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
        queuedAt: new Date(job.queuedAt),
        expiresAt,
      })
      // A retry of the same run may park it twice.
      .onConflictDoNothing(),
  );
}

type ParkedRow = typeof parkedJob.$inferSelect;

/** Moves parked jobs back to the outbox, to run with their progress. */
async function requeue(tx: Transaction, rows: readonly ParkedRow[]) {
  if (rows.length === 0) return;
  for (const row of rows) {
    await writeJob(tx, {
      id: row.id,
      orgId: row.orgId,
      name: row.name,
      data: row.data,
      queuedAt: row.queuedAt.toISOString(),
      resumed: true,
      progress: row.progress,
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
