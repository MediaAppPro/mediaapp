// Workspaces and workspace roles (module contract, section 20; #105).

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
  /** Add, remove and change the role of a workspace's members. */
  manageMembers: "workspace.members.manage",
} as const;
