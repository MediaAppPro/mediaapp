import type { Bootstrap } from "@mediaapp/shared";
import { and, eq } from "drizzle-orm";
import { withOrgContext } from "../db/client.ts";
import { type Role, organizationModule } from "../db/schema.ts";
import type { MembershipServices } from "../organizations/organizations.ts";
import type { ModuleRegistry } from "./registry.ts";

/**
 * What the web app needs after sign-in (module contract, section 14): the
 * installed modules the organization has enabled, in installation order, and
 * the permissions the role grants among theirs. A disabled module's
 * permissions grant nothing, as with `ctx.can()`.
 */
export async function loadBootstrap(
  services: MembershipServices,
  registry: ModuleRegistry,
  orgId: string,
  role: Role,
): Promise<Omit<Bootstrap, "orgId" | "role">> {
  const rows = await withOrgContext(services.db, orgId, (tx) =>
    tx
      .select({ moduleId: organizationModule.moduleId })
      .from(organizationModule)
      .where(
        and(
          eq(organizationModule.orgId, orgId),
          eq(organizationModule.enabled, true),
        ),
      ),
  );
  const enabled = new Set(rows.map((row) => row.moduleId));
  const modules = registry.modules.filter(({ id }) => enabled.has(id));
  return {
    modules: modules.map(({ id }) => id),
    permissions: modules.flatMap((manifest) =>
      (manifest.permissions ?? [])
        .filter(
          ({ defaultRoles }) => role === "owner" || defaultRoles.includes(role),
        )
        .map(({ key }) => key),
    ),
  };
}
