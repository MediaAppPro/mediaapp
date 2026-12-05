import { and, eq, sql } from "drizzle-orm";
import { withOrgContext } from "../db/client.ts";
import { organizationModule, parkedJob } from "../db/schema.ts";
import type { MembershipServices } from "../organizations/organizations.ts";
import type { WhenDisabled } from "./manifest.ts";
import type { ModuleRegistry } from "./registry.ts";

/** An installed module as an organization's admin sees it. */
export interface ModuleState {
  id: string;
  enabled: boolean;
  /**
   * Jobs kept while the module was disabled, by policy: the pending work to
   * show before disabling (module contract, section 7). Expired jobs are not
   * counted.
   */
  parked: Record<WhenDisabled, number>;
}

/** Every installed module, in installation order, with its state. */
export async function listModuleStates(
  services: MembershipServices,
  registry: ModuleRegistry,
  orgId: string,
): Promise<ModuleState[]> {
  const { rows, counts } = await withOrgContext(
    services.db,
    orgId,
    async (tx) => ({
      rows: await tx
        .select({
          moduleId: organizationModule.moduleId,
          enabled: organizationModule.enabled,
        })
        .from(organizationModule)
        .where(eq(organizationModule.orgId, orgId)),
      counts: await tx
        .select({
          moduleId: parkedJob.moduleId,
          policy: parkedJob.policy,
          count: sql<number>`count(*)::int`,
        })
        .from(parkedJob)
        .where(
          and(
            eq(parkedJob.orgId, orgId),
            sql`(${parkedJob.expiresAt} is null or ${parkedJob.expiresAt} > now())`,
          ),
        )
        .groupBy(parkedJob.moduleId, parkedJob.policy),
    }),
  );
  const enabled = new Map(rows.map((row) => [row.moduleId, row.enabled]));
  return registry.modules.map(({ id }) => {
    const parked: Record<WhenDisabled, number> = {
      expire: 0,
      resume: 0,
      hold: 0,
    };
    for (const row of counts) {
      if (row.moduleId === id) parked[row.policy] = row.count;
    }
    return { id, enabled: enabled.get(id) ?? false, parked };
  });
}
