import type { Bootstrap } from "@mediaapp/shared";
import { and, eq } from "drizzle-orm";
import { organizationModule } from "../db/schema.ts";
import type { MembershipServices } from "../organizations/organizations.ts";
import {
  asWorkspaceUser,
  listVisibleWorkspaces,
  workspaceGrants,
} from "../workspaces/access.ts";
import { CORE_PERMISSIONS } from "./core-permissions.ts";
import type {
  ModuleUser,
  ModuleWorkspace,
  PermissionDeclaration,
} from "./manifest.ts";
import type { ModuleRegistry } from "./registry.ts";

/**
 * What the web app needs after sign-in (module contract, sections 15 and
 * 20): the installed modules the organization has enabled, in installation
 * order; the permissions the user holds among core's and theirs, the
 * organization-scoped ones from the role and the workspace-scoped ones in
 * `workspace`, as `ctx.can()` resolves them; and the workspaces the user can
 * open. A disabled module's permissions grant nothing. `workspace` is the
 * one the request's header named, already checked by the guard.
 */
export async function loadBootstrap(
  services: MembershipServices,
  registry: ModuleRegistry,
  orgId: string,
  user: ModuleUser,
  workspace?: ModuleWorkspace,
): Promise<Pick<Bootstrap, "modules" | "permissions" | "workspaces">> {
  const { rows, workspaces, grants } = await asWorkspaceUser(
    services.db,
    orgId,
    user.id,
    async (tx) => ({
      rows: await tx
        .select({ moduleId: organizationModule.moduleId })
        .from(organizationModule)
        .where(
          and(
            eq(organizationModule.orgId, orgId),
            eq(organizationModule.enabled, true),
          ),
        ),
      workspaces: await listVisibleWorkspaces(tx, orgId),
      grants: workspace
        ? await workspaceGrants(tx, orgId, workspace.id)
        : undefined,
    }),
  );
  const enabled = new Set(rows.map((row) => row.moduleId));
  const modules = registry.modules.filter(({ id }) => enabled.has(id));
  const held = new Set(grants?.permissions);
  const granted = (declarations: readonly PermissionDeclaration[]) =>
    declarations
      .filter(({ key, scope, defaultRoles }) =>
        scope === "organization"
          ? user.role === "owner" || defaultRoles.includes(user.role)
          : grants !== undefined && (grants.all || held.has(key)),
      )
      .map(({ key }) => key);
  return {
    modules: modules.map(({ id }) => id),
    // Core's own first: core is always on.
    permissions: [
      ...granted(CORE_PERMISSIONS),
      ...modules.flatMap((manifest) => granted(manifest.permissions ?? [])),
    ],
    workspaces,
  };
}
