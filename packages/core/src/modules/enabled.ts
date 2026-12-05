import { and, eq, sql } from "drizzle-orm";
import { forgetCached } from "../cache.ts";
import { type Database, withOrgContext } from "../db/client.ts";
import { organizationModule } from "../db/schema.ts";
import { CoreError } from "../errors.ts";
import type { MembershipServices } from "../organizations/organizations.ts";
import { requeueParkedJobs } from "./jobs.ts";
import type { ModuleRegistry } from "./registry.ts";

/** How long an enabled check is cached. A change deletes it at once. */
const ENABLED_TTL_SECONDS = 60;

const enabledKey = (orgId: string, moduleId: string) =>
  `module-enabled:${orgId}:${moduleId}`;

/** Reads the stored state; no row means disabled. */
async function readEnabled(
  db: Database,
  orgId: string,
  moduleId: string,
): Promise<boolean> {
  const [row] = await withOrgContext(db, orgId, (tx) =>
    tx
      .select({ enabled: organizationModule.enabled })
      .from(organizationModule)
      .where(
        and(
          eq(organizationModule.orgId, orgId),
          eq(organizationModule.moduleId, moduleId),
        ),
      ),
  );
  return row?.enabled ?? false;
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
    if (cached !== null) return cached === "1";
  } catch (error) {
    onCacheError?.("get", error);
  }

  const enabled = await readEnabled(db, orgId, moduleId);
  try {
    await cache.set(key, enabled ? "1" : "0", "EX", ENABLED_TTL_SECONDS);
  } catch (error) {
    onCacheError?.("set", error);
  }
  return enabled;
}

/**
 * Turns an installed module on or off for an organization. Disabling keeps
 * the module's data. Enabling queues the module's parked `resume` and
 * unexpired `expire` jobs again, in the same transaction. The cached state is deleted inside the transaction, so
 * the change fails rather than leave a stale value if Valkey is down, and
 * again after commit in case a request cached it in between.
 */
export async function setModuleEnabled(
  services: MembershipServices,
  registry: ModuleRegistry,
  orgId: string,
  moduleId: string,
  enabled: boolean,
): Promise<void> {
  if (!registry.module(moduleId)) {
    throw new CoreError("error.module.not_installed", 404, { moduleId });
  }
  const key = enabledKey(orgId, moduleId);
  await withOrgContext(services.db, orgId, async (tx) => {
    await tx
      .insert(organizationModule)
      .values({ orgId, moduleId, enabled })
      .onConflictDoUpdate({
        target: [organizationModule.orgId, organizationModule.moduleId],
        set: { enabled, updatedAt: sql`now()` },
      });
    if (enabled) await requeueParkedJobs(tx, orgId, moduleId);
    await forgetCached(services.cache, key, services.onCacheError);
  });
  await forgetCached(services.cache, key, services.onCacheError).catch(
    () => undefined,
  );
}
