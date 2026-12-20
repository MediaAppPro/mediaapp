// Settings → Roles (#105, PR 11): the organization's workspace roles and the
// workspace-scoped permissions each holds, for owners and admins.
import { type WorkspaceRole, workspaceRoutes } from "@mediaapp/shared";
import type { TFunction } from "i18next";
import type { Api } from "./api.ts";

export type { WorkspaceRole };

/** A declared workspace-scoped permission and the module that declares it. */
export interface DeclaredPermission {
  key: string;
  moduleId: string;
}

/** The roles, and the permissions the grid offers. */
export interface RolesAndPermissions {
  roles: WorkspaceRole[];
  permissions: DeclaredPermission[];
}

/** The id core's own permissions go by, where a module's id would. */
export const CORE_GROUP = "core";

export function listRoles(api: Api): Promise<RolesAndPermissions> {
  return api(workspaceRoutes.listWorkspaceRoles);
}

/** A new role, starting with the permissions of `copyFrom`. */
export function createRole(
  api: Api,
  name: string,
  copyFrom: string | undefined,
): Promise<WorkspaceRole> {
  return api(workspaceRoutes.createWorkspaceRole, {
    body: copyFrom === undefined ? { name } : { name, copyFrom },
  });
}

/** Renames, archives or restores a role. */
export function updateRole(
  api: Api,
  roleId: string,
  change: { name?: string; archived?: boolean },
): Promise<WorkspaceRole> {
  return api(workspaceRoutes.updateWorkspaceRole, {
    params: { roleId },
    body: change,
  });
}

/** Gives a role one permission, or takes it away. */
export function setPermission(
  api: Api,
  roleId: string,
  permission: string,
  held: boolean,
): Promise<WorkspaceRole> {
  return api(workspaceRoutes.changeRolePermissions, {
    params: { roleId },
    body: held ? { grant: [permission] } : { revoke: [permission] },
  });
}

/** The permissions of one module, or of core. */
export interface PermissionGroup {
  moduleId: string;
  keys: string[];
}

/**
 * The permissions grouped by module, core's first, the rest in the order
 * the server lists them. A disabled module's permissions are left out: they
 * stay stored, but the page does not show them (module contract, section
 * 13).
 */
export function permissionGroups(
  permissions: readonly DeclaredPermission[],
  enabled: ReadonlySet<string>,
): PermissionGroup[] {
  const groups = new Map<string, string[]>();
  for (const { key, moduleId } of permissions) {
    if (moduleId !== CORE_GROUP && !enabled.has(moduleId)) continue;
    groups.set(moduleId, [...(groups.get(moduleId) ?? []), key]);
  }
  return [...groups]
    .map(([moduleId, keys]) => ({ moduleId, keys }))
    .sort(
      (a, b) =>
        Number(b.moduleId === CORE_GROUP) - Number(a.moduleId === CORE_GROUP),
    );
}

/**
 * One line on what a permission allows, from the messages of whoever
 * declares it: `app.permission.<key>` for core, and for a module
 * `<id>.permission.<key without "<id>.">` in its own namespace. Without one,
 * the key itself.
 */
export function permissionLabel(
  t: TFunction,
  { key, moduleId }: DeclaredPermission,
): string {
  if (moduleId === CORE_GROUP) {
    return t(`app.permission.${key}`, { defaultValue: key });
  }
  const own = key.startsWith(`${moduleId}.`)
    ? key.slice(moduleId.length + 1)
    : key;
  return t(`${moduleId}.permission.${own}`, {
    ns: moduleId,
    defaultValue: key,
  });
}

/**
 * Why a role cannot be archived, or `null` when it can: Contributor is the
 * role core gives every new member while there is one workspace, a role
 * anyone holds stays open, and so does a role any team holds in any
 * workspace, even an archived team or one with no members (#103, decision
 * 12). The server refuses all three too.
 */
export function archiveBlock(
  role: Pick<WorkspaceRole, "key" | "holders" | "archived" | "teamHolders">,
): "contributor" | "held" | "teams" | null {
  if (role.archived) return null;
  if (role.key === "contributor") return "contributor";
  if (role.holders > 0) return "held";
  return role.teamHolders.length > 0 ? "teams" : null;
}

/**
 * Whether turning a permission off needs a confirmation first: when people
 * hold the role, they lose it at once.
 */
export function confirmsRevoke(
  role: Pick<WorkspaceRole, "holders">,
  held: boolean,
): boolean {
  return !held && role.holders > 0;
}
