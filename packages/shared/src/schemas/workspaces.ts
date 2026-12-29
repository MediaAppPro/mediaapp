// Workspaces and workspace roles (module contract, section 20; #105).
import * as z from "zod";
import { id } from "./common.ts";

/** The workspace roles every organization starts with, in order. */
export const STARTING_WORKSPACE_ROLES = [
  "manager",
  "contributor",
  "reviewer",
] as const;
export type StartingWorkspaceRole = (typeof STARTING_WORKSPACE_ROLES)[number];

/**
 * Where a permission is granted: by the organization role, or by the roles a
 * person holds in the workspace in question.
 */
export const PERMISSION_SCOPES = ["organization", "workspace"] as const;
export type PermissionScope = (typeof PERMISSION_SCOPES)[number];

/** The workspace-scoped permissions core declares itself. */
export const WORKSPACE_PERMISSIONS = {
  /**
   * Add, remove and change the role of a workspace's members, and set how
   * each item type uses its workflow there (#173).
   */
  manageMembers: "workspace.members.manage",
} as const;

/**
 * The request header that names the workspace a request works in, by the
 * workspace's id. Absent for a request that works in none, such as one from
 * a member who belongs to no workspace.
 */
export const WORKSPACE_HEADER = "x-mediaapp-workspace";

/**
 * The header guard's answer to a workspace the request cannot work in: one
 * that names nothing, is archived (for anyone but an owner or admin), or is
 * not the caller's. The app drops its choice and loads again without it.
 */
export const WORKSPACE_UNAVAILABLE = "error.workspace.unavailable";

/** The longest name a workspace can have. */
export const WORKSPACE_NAME_MAX = 100;

/** The workspace a request works in. */
export const currentWorkspace = z.object({
  id,
  number: z.number().int().min(0),
});

/**
 * A workspace the user can open. Workspace 0 has a `key` until it is
 * renamed, which the web app translates; a renamed or added one has a
 * `name`, shown as written. Only owners and admins see archived ones.
 */
export const visibleWorkspace = currentWorkspace.extend({
  key: z.string().max(100).nullable(),
  name: z.string().max(WORKSPACE_NAME_MAX).nullable(),
  archived: z.boolean(),
});
export type VisibleWorkspace = z.infer<typeof visibleWorkspace>;

/**
 * A workspace as a response names it to someone who can open it (#105,
 * section 2): its number, and its `key` or `name` as in `visibleWorkspace`.
 * The id stays internal. To someone who cannot open it, a response carries
 * null and a flag instead, never its name, number or id.
 */
export const workspaceLabel = z.object({
  number: z.number().int().min(0),
  key: z.string().max(100).nullable(),
  name: z.string().max(WORKSPACE_NAME_MAX).nullable(),
});
export type WorkspaceLabel = z.infer<typeof workspaceLabel>;
