import { randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import {
  type Database,
  type Transaction,
  withOrgContext,
} from "../db/client.ts";
import { organizationModule } from "../db/schema.ts";
import { CoreError } from "../errors.ts";
import type { MembershipServices } from "../organizations/organizations.ts";
import { asWholeOrganization } from "../workspaces/workspaces.ts";
import { tellModules } from "../workflows/system.ts";
import { requeueParkedJobs } from "./jobs.ts";
import { writeJob } from "./outbox.ts";
import type { ModuleRegistry } from "./registry.ts";

/**
 * How long an enabled check is cached. A change does not wait for it: it
 * holds the entry empty for this long (see `holdEnabled`).
 */
const ENABLED_TTL_SECONDS = 60;

const enabledKey = (orgId: string, moduleId: string) =>
  `module-enabled:${orgId}:${moduleId}`;

/** Reads the stored state; no row means disabled. */
async function readEnabled(
  db: Database,
  orgId: string,
  moduleId: string,
): Promise<boolean> {
  return (await enabledSince(db, orgId, moduleId)) !== undefined;
}

/**
 * When the module was last turned on for the organization, read from
 * PostgreSQL; undefined while it is off. A row turned on before the time was
 * recorded counts as on since long ago.
 */
export async function enabledSince(
  db: Database,
  orgId: string,
  moduleId: string,
): Promise<Date | undefined> {
  const [row] = await withOrgContext(db, orgId, (tx) =>
    tx
      .select({
        enabled: organizationModule.enabled,
        enabledAt: organizationModule.enabledAt,
      })
      .from(organizationModule)
      .where(
        and(
          eq(organizationModule.orgId, orgId),
          eq(organizationModule.moduleId, moduleId),
        ),
      ),
  );
  if (!row?.enabled) return undefined;
  return row.enabledAt ?? new Date(0);
}

/**
 * Whether the module is on for the organization, read in `tx`. With `lock`,
 * it stays as it is until `tx` ends, and a change under way is waited for.
 */
export async function moduleEnabledIn(
  tx: Transaction,
  orgId: string,
  moduleId: string,
  { lock = false }: { lock?: boolean } = {},
): Promise<boolean> {
  const { rows } = await tx.execute<{ enabled: boolean }>(
    sql`select enabled from core.organization_module
         where org_id = ${orgId} and module_id = ${moduleId}
         ${lock ? sql`for share` : sql``}`,
  );
  return rows[0]?.enabled === true;
}

/**
 * Whether the organization has the module turned on (module contract,
 * section 7). Cached in Valkey for a short time; read from PostgreSQL when
 * Valkey misses or is down.
 */
export async function isModuleEnabled(
  { db, cache, onCacheError }: MembershipServices,
  orgId: string,
  moduleId: string,
): Promise<boolean> {
  const key = enabledKey(orgId, moduleId);
  try {
    const cached = await cache.get(key);
    if (cached) return cached === "1";
  } catch (error) {
    onCacheError?.("get", error);
  }

  const enabled = await readEnabled(db, orgId, moduleId);
  try {
    // Only where the cache is empty: never over what a change wrote since
    // this request read the state (see `holdEnabled`).
    await cache.set(key, enabled ? "1" : "0", "EX", ENABLED_TTL_SECONDS, "NX");
  } catch (error) {
    onCacheError?.("set", error);
  }
  return enabled;
}

/**
 * Keeps a module's cached state empty for one cache lifetime, so that every
 * check reads the state from PostgreSQL meanwhile. Deleting the entry is not
 * enough: a check that read the old state just before the commit would write
 * it back just after, and a module just disabled would be served as enabled
 * until it expired. `isModuleEnabled` fills the cache only where it is
 * empty, and takes an empty value as a miss.
 *
 * It fails with `error.service.unavailable` when Valkey cannot be reached.
 */
async function holdEnabled(
  { cache, onCacheError }: MembershipServices,
  key: string,
): Promise<void> {
  try {
    await cache.set(key, "", "EX", ENABLED_TTL_SECONDS);
  } catch (error) {
    onCacheError?.("set", error);
    throw new CoreError("error.service.unavailable", 503, {}, { cause: error });
  }
}

/** Core's own jobs that run a module's `onEnable` and `onDisable`. */
export const MODULE_ENABLED_JOB = "core.module-enabled";
export const MODULE_DISABLED_JOB = "core.module-disabled";

/**
 * Turns an installed module on or off for an organization (module contract,
 * section 7). Disabling keeps the module's data. In the same transaction:
 * - enabling records when it happened (see `jobDecision`) and queues the
 *   module's parked `resume` and unexpired `expire` jobs again, and tells
 *   the module of the workflow steps that wait for it (section 14);
 * - a real change queues a job that runs the module's `onEnable` or
 *   `onDisable`.
 *
 * Valkey is not touched while the transaction is open. The cached state is
 * held empty (`holdEnabled`) before the transaction, so no check can carry
 * the old state past the commit and an outage fails the change with nothing
 * changed, and again after the commit, so the hold lasts a full lifetime
 * from the change. A failure after the commit is not raised: the change has
 * happened. Returns whether the state changed.
 */
export async function setModuleEnabled(
  services: MembershipServices,
  registry: ModuleRegistry,
  orgId: string,
  moduleId: string,
  enabled: boolean,
): Promise<boolean> {
  if (!registry.module(moduleId)) {
    throw new CoreError("error.module.not_installed", 404, { moduleId });
  }
  const key = enabledKey(orgId, moduleId);
  await holdEnabled(services, key);
  const changed = await withOrgContext(services.db, orgId, async (tx) => {
    const ofModule = and(
      eq(organizationModule.orgId, orgId),
      eq(organizationModule.moduleId, moduleId),
    );
    // The row must exist to be locked: with none, concurrent first
    // activations would each see a change. A new row is off, as no row was.
    await tx
      .insert(organizationModule)
      .values({ orgId, moduleId, enabled: false })
      .onConflictDoNothing();
    const [current] = await tx
      .select({ enabled: organizationModule.enabled })
      .from(organizationModule)
      .where(ofModule)
      .for("update");
    const changed = current?.enabled !== enabled;
    if (enabled) await requeueParkedJobs(tx, orgId, moduleId);
    if (changed && enabled) {
      await asWholeOrganization(tx, () =>
        tellModules(
          tx,
          orgId,
          sql`split_part(s.step_type, '/', 1) = ${moduleId}`,
        ),
      );
    }
    if (changed) {
      await writeJob(tx, {
        id: randomUUID(),
        orgId,
        name: enabled ? MODULE_ENABLED_JOB : MODULE_DISABLED_JOB,
        data: { moduleId },
        queuedAt: new Date().toISOString(),
        resumed: false,
        progress: null,
      });
      // Last, so `enabled_at` is as close to the commit as it can be. It is
      // on the same clock as a job's `queuedAt` (see `databaseNow`).
      await tx
        .update(organizationModule)
        .set({
          enabled,
          updatedAt: sql`now()`,
          ...(enabled ? { enabledAt: sql`clock_timestamp()` } : {}),
        })
        .where(ofModule);
    }
    return changed;
  });
  await holdEnabled(services, key).catch(() => undefined);
  return changed;
}
