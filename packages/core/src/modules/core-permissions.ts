import { ITEM_PERMISSIONS } from "@mediaapp/shared";
import type { PermissionDeclaration } from "./manifest.ts";

/**
 * The permissions core declares itself (module contract, section 13), in the
 * same shape a module declares its own. Core is always on, so they always
 * apply; `ctx.can()` and the bootstrap response list them first.
 *
 * `items.trash` reaches any item for an owner or admin, and only the items a
 * member created for a member; core's items code applies that rule.
 */
export const CORE_PERMISSIONS: readonly PermissionDeclaration[] = [
  { key: ITEM_PERMISSIONS.read, defaultRoles: ["admin", "member"] },
  { key: ITEM_PERMISSIONS.create, defaultRoles: ["admin", "member"] },
  { key: ITEM_PERMISSIONS.update, defaultRoles: ["admin", "member"] },
  { key: ITEM_PERMISSIONS.trash, defaultRoles: ["admin", "member"] },
  { key: ITEM_PERMISSIONS.delete, defaultRoles: ["admin"] },
  { key: ITEM_PERMISSIONS.manage, defaultRoles: ["admin"] },
];

/** The id core's own declarations go by, where a module's id would. */
export const CORE_ID = "core";
