import {
  ITEM_PERMISSIONS,
  TEAM_PERMISSIONS,
  WORKFLOW_PERMISSIONS,
  WORKSPACE_PERMISSIONS,
} from "@mediaapp/shared";
import type { ModuleManifest, PermissionDeclaration } from "./manifest.ts";

/**
 * The permissions core declares itself (module contract, section 13), in the
 * same shape a module declares its own. Core is always on, so they always
 * apply; `ctx.can()` and the bootstrap response list them first.
 *
 * `items.trash` reaches any item for an owner or admin, and only the items a
 * member created for a member; core's items code applies that rule.
 *
 * `workspace.members.manage` lets the holder add, remove and change the role
 * of the members of a workspace (#105, decision 3). Owners and admins hold
 * it in every workspace. The same people set how each item type uses its
 * workflow there, name who does a step, and make the exceptions of a
 * workflow, for the items at home there (#173).
 *
 * `teams.read` lets every member see all teams and their members;
 * `teams.manage` is for owners and admins (#103). A lead changes the
 * ordinary members of their own team without it; core checks the flag.
 *
 * `workflows.manage` is for owners and admins, who define the workflows of
 * the whole organization (#173).
 */
export const CORE_PERMISSIONS: readonly PermissionDeclaration[] = [
  {
    key: ITEM_PERMISSIONS.read,
    scope: "organization",
    defaultRoles: ["admin", "member"],
  },
  {
    key: ITEM_PERMISSIONS.create,
    scope: "organization",
    defaultRoles: ["admin", "member"],
  },
  {
    key: ITEM_PERMISSIONS.update,
    scope: "organization",
    defaultRoles: ["admin", "member"],
  },
  {
    key: ITEM_PERMISSIONS.trash,
    scope: "organization",
    defaultRoles: ["admin", "member"],
  },
  {
    key: ITEM_PERMISSIONS.delete,
    scope: "organization",
    defaultRoles: ["admin"],
  },
  {
    key: ITEM_PERMISSIONS.manage,
    scope: "organization",
    defaultRoles: ["admin"],
  },
  {
    key: TEAM_PERMISSIONS.read,
    scope: "organization",
    defaultRoles: ["admin", "member"],
  },
  {
    key: TEAM_PERMISSIONS.manage,
    scope: "organization",
    defaultRoles: ["admin"],
  },
  {
    key: WORKFLOW_PERMISSIONS.manage,
    scope: "organization",
    defaultRoles: ["admin"],
  },
  {
    key: WORKSPACE_PERMISSIONS.manageMembers,
    scope: "workspace",
    defaultRoles: ["manager"],
  },
];

/** The id core's own declarations go by, where a module's id would. */
export const CORE_ID = "core";

/**
 * Every permission core and the given modules declare, core's first. The
 * modules are the installed ones, enabled or not: a disabled module's
 * permissions are kept (section 13).
 */
export function declaredPermissions(
  modules: readonly Pick<ModuleManifest, "permissions">[],
): PermissionDeclaration[] {
  return [
    ...CORE_PERMISSIONS,
    ...modules.flatMap((manifest) => manifest.permissions ?? []),
  ];
}
