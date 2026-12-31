import { type Bootstrap, WORKSPACE_PERMISSIONS } from "@mediaapp/shared";
import { and, eq } from "drizzle-orm";
import { organization, organizationModule } from "../db/schema.ts";
import {
  type MembershipServices,
  isPrimaryOwnerIn,
} from "../organizations/organizations.ts";
import {
  asWorkspaceUser,
  listVisibleWorkspaces,
  workspaceGrantsIn,
} from "../workspaces/access.ts";
import { leadsAnyTeam } from "../teams/teams.ts";
import { hasSeveralOpenWorkspaces } from "../workspaces/workspaces.ts";
import { CORE_PERMISSIONS } from "./core-permissions.ts";
import type {
  ModuleUser,
  ModuleWorkspace,
  PermissionDeclaration,
} from "./manifest.ts";
import type { ModuleRegistry } from "./registry.ts";

/**
 * What the web app needs after sign-in (module contract, sections 15 and
 * 20): the organization's name; the installed modules the organization has enabled, in installation
 * order; the permissions the user holds among core's and theirs, the
 * organization-scoped ones from the role and the workspace-scoped ones in
 * `workspace`, as `ctx.can()` resolves them; and the workspaces the user can
 * open, with those whose members they may manage (for the switcher's
 * "Manage members"); whether the user leads a team that is not archived
 * (for the way to the Teams settings); whether the organization has more
 * than one open workspace, for every member, telling nothing else about the
 * workspaces they cannot open; and whether the user is the organization's
 * primary owner (#176). A disabled module's permissions grant nothing.
 * `workspace` is the one the request's header named, already checked by
 * the guard.
 */
export async function loadBootstrap(
  services: MembershipServices,
  registry: ModuleRegistry,
  orgId: string,
  user: ModuleUser,
  workspace?: ModuleWorkspace,
): Promise<
  Pick<
    Bootstrap,
    | "orgName"
    | "modules"
    | "permissions"
    | "workspaces"
    | "manageMembersIn"
    | "leadsTeam"
    | "severalWorkspaces"
    | "primaryOwner"
  >
> {
  const {
    named,
    rows,
    workspaces,
    grantsIn,
    leadsTeam,
    severalWorkspaces,
    primaryOwner,
  } = await asWorkspaceUser(services.db, orgId, user.id, async (tx) => {
    const visible = await listVisibleWorkspaces(tx, orgId);
    return {
      named: await tx
        .select({ name: organization.name })
        .from(organization)
        .where(eq(organization.orgId, orgId)),
      rows: await tx
        .select({ moduleId: organizationModule.moduleId })
        .from(organizationModule)
        .where(
          and(
            eq(organizationModule.orgId, orgId),
            eq(organizationModule.enabled, true),
          ),
        ),
      workspaces: visible,
      grantsIn: await workspaceGrantsIn(
        tx,
        orgId,
        visible.map(({ id }) => id),
      ),
      leadsTeam: await leadsAnyTeam(tx, orgId, user.id),
      severalWorkspaces: await hasSeveralOpenWorkspaces(tx, orgId),
      primaryOwner: await isPrimaryOwnerIn(tx, orgId, user.id),
    };
  });
  const grants = workspace ? grantsIn.get(workspace.id) : undefined;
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
    orgName: named[0]?.name ?? "",
    modules: modules.map(({ id }) => id),
    // Core's own first: core is always on.
    permissions: [
      ...granted(CORE_PERMISSIONS),
      ...modules.flatMap((manifest) => granted(manifest.permissions ?? [])),
    ],
    workspaces,
    manageMembersIn: workspaces
      .filter(({ id }) => {
        const there = grantsIn.get(id);
        return (
          there !== undefined &&
          (there.all ||
            there.permissions.includes(WORKSPACE_PERMISSIONS.manageMembers))
        );
      })
      .map(({ number }) => number),
    leadsTeam,
    severalWorkspaces,
    primaryOwner,
  };
}
