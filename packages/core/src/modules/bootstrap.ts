import type { Bootstrap } from "@mediaapp/shared";
import { and, eq } from "drizzle-orm";
import { withOrgContext } from "../db/client.ts";
import { type Role, organizationModule } from "../db/schema.ts";
import type { MembershipServices } from "../organizations/organizations.ts";
import { CORE_PERMISSIONS } from "./core-permissions.ts";
import type { PermissionDeclaration } from "./manifest.ts";
import type { ModuleRegistry } from "./registry.ts";

/**
 * What the web app needs after sign-in (module contract, section 15): the
 * installed modules the organization has enabled, in installation order, and
 * the organization-scoped permissions the role grants among core's and
 * theirs. A disabled module's permissions grant nothing, as with
 * `ctx.can()`. Workspace-scoped permissions are not listed until the
 * response names a current workspace (#105, PR 4).
 */
export async function loadBootstrap(
  services: MembershipServices,
  registry: ModuleRegistry,
  orgId: string,
  role: Role,
): Promise<Pick<Bootstrap, "modules" | "permissions">> {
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
  const granted = (declarations: readonly PermissionDeclaration[]) =>
    declarations
      .filter(
        ({ scope, defaultRoles }) =>
          scope === "organization" &&
          (role === "owner" || defaultRoles.includes(role)),
      )
      .map(({ key }) => key);
  return {
    modules: modules.map(({ id }) => id),
    // Core's own first: core is always on.
    permissions: [
      ...granted(CORE_PERMISSIONS),
      ...modules.flatMap((manifest) => granted(manifest.permissions ?? [])),
    ],
  };
}
