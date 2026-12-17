// The routes for workspaces, their members, workspace roles and the access
// history (#105, PR 6). A workspace is named by its number in addresses;
// its id stays for the workspace header and `ctx`.
import * as z from "zod";
import { noNul } from "../contracts/search.ts";
import { permissionKey } from "./bootstrap.ts";
import { id, role, timestamp } from "./common.ts";
import {
  notificationCursor,
  splitNotificationCursor,
} from "./notifications.ts";
import { defineRoutes } from "./routes.ts";
import { WORKSPACE_NAME_MAX, visibleWorkspace } from "./workspaces.ts";

/** The longest name a workspace role can have. */
export const WORKSPACE_ROLE_NAME_MAX = 100;

/** The most permissions one change of a role may grant, and revoke. */
export const ROLE_PERMISSION_CHANGE_MAX = 500;

/** The most access history entries one page holds. */
export const ACCESS_HISTORY_PAGE_MAX = 100;

/** The kinds of thing an access change is made to. */
export const ACCESS_SUBJECTS = ["workspace", "workspace_role", "team"] as const;
export type AccessSubject = (typeof ACCESS_SUBJECTS)[number];

/** A workspace's number as it appears in an address: digits only. */
const workspaceNumber = z
  .string()
  .max(10)
  .regex(/^\d+$/)
  .transform(Number)
  .pipe(z.number().int().min(0).max(2_147_483_647));

const workspaceParams = z.strictObject({ number: workspaceNumber });
const memberParams = z.strictObject({ number: workspaceNumber, userId: id });
const roleParams = z.strictObject({ roleId: id });

const workspaceName = z
  .string()
  .trim()
  .min(1)
  .max(WORKSPACE_NAME_MAX)
  .refine(noNul);

const roleName = z
  .string()
  .trim()
  .min(1)
  .max(WORKSPACE_ROLE_NAME_MAX)
  .refine(noNul);

/**
 * The position after the last entry of a page: the time to the microsecond
 * and the id, as for notifications.
 */
export const accessHistoryCursor = notificationCursor;

/** A cursor's two parts; `accessHistoryCursor` checks both. */
export function splitAccessHistoryCursor(cursor: string): {
  at: string;
  id: string;
} {
  const { createdAt, id: entryId } = splitNotificationCursor(cursor);
  return { at: createdAt, id: entryId };
}

const pageQuery = {
  cursor: accessHistoryCursor.optional(),
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(ACCESS_HISTORY_PAGE_MAX)
    .default(50),
};

/**
 * One access change. `change` holds `action` and the ids and the values
 * before and after: codes and ids, never text. `workspaceNumber` is set
 * when the subject is a workspace.
 */
export const accessHistoryEntry = z.object({
  id,
  at: timestamp,
  /** Null when no person caused it, or the person was deleted. */
  actorId: id.nullable(),
  subjectType: z.enum(ACCESS_SUBJECTS),
  subjectId: id,
  workspaceNumber: z.number().int().nullable(),
  change: z.record(z.string(), z.json()),
});
export type AccessHistoryEntry = z.infer<typeof accessHistoryEntry>;

const accessHistoryPage = z.object({
  entries: z.array(accessHistoryEntry),
  /** Pass as `cursor` for the next page; null on the last one. */
  nextCursor: z.string().nullable(),
});
export type AccessHistoryPage = z.infer<typeof accessHistoryPage>;

/** A person in a workspace, as those who manage its members see them. */
export const workspaceMember = z.object({
  userId: id,
  name: z.string(),
  /** The workspace role they hold there directly. */
  roleId: id,
  /**
   * Their organization role: owners and admins hold every workspace
   * permission through it, and the page shows it instead of `roleId`.
   */
  organizationRole: role,
  /**
   * Whether the caller may give them another role: never their own row,
   * and only when their role is within the caller's permissions there,
   * unless the caller is an owner or admin.
   */
  canChange: z.boolean(),
  /**
   * Whether the caller may remove them: themselves, or as `canChange`.
   * Never in the organization's only open workspace, which everyone
   * belongs to: then false for every member, the caller included.
   */
  canRemove: z.boolean(),
});
export type WorkspaceMember = z.infer<typeof workspaceMember>;

/**
 * A workspace role. A starting role has a `key`, which the web app
 * translates; an added or renamed one has a `name`, shown as written.
 */
const roleSummary = z.object({
  id,
  key: z.string().nullable(),
  name: z.string().nullable(),
});

export const workspaceRole = roleSummary.extend({
  position: z.number().int(),
  archived: z.boolean(),
  /** The permissions it holds, declared or not. */
  permissions: z.array(z.string()),
  /**
   * How many people hold it directly, in any workspace, archived ones too:
   * a role anyone holds cannot be archived.
   */
  holders: z.number().int().min(0),
});
export type WorkspaceRole = z.infer<typeof workspaceRole>;

export const workspaceRoutes = defineRoutes({
  // Owners and admins: every workspace, archived ones too.
  listWorkspaces: {
    method: "GET",
    url: "/api/organizations/current/workspaces",
    schema: {
      response: {
        200: z.object({ workspaces: z.array(visibleWorkspace) }),
      },
    },
  },

  createWorkspace: {
    method: "POST",
    url: "/api/organizations/current/workspaces",
    schema: {
      body: z.strictObject({ name: workspaceName }),
      response: { 201: visibleWorkspace },
    },
  },

  /** Renames, archives or restores a workspace. Workspace 0 stays open. */
  updateWorkspace: {
    method: "PATCH",
    url: "/api/organizations/current/workspaces/:number",
    schema: {
      params: workspaceParams,
      body: z.strictObject({
        name: workspaceName.optional(),
        archived: z.boolean().optional(),
      }),
      response: { 200: visibleWorkspace },
    },
  },

  // Owners, admins and those who hold `workspace.members.manage` in the
  // workspace. `roles` are the open roles; `assignableRoleIds` those the
  // caller may give, whose permissions are all among the caller's there.
  listWorkspaceMembers: {
    method: "GET",
    url: "/api/organizations/current/workspaces/:number/members",
    schema: {
      params: workspaceParams,
      response: {
        200: z.object({
          members: z.array(workspaceMember),
          roles: z.array(roleSummary),
          assignableRoleIds: z.array(id),
        }),
      },
    },
  },

  addWorkspaceMember: {
    method: "POST",
    url: "/api/organizations/current/workspaces/:number/members",
    schema: {
      params: workspaceParams,
      body: z.strictObject({ userId: id, roleId: id }),
      response: { 201: workspaceMember },
    },
  },

  changeWorkspaceMember: {
    method: "PATCH",
    url: "/api/organizations/current/workspaces/:number/members/:userId",
    schema: {
      params: memberParams,
      body: z.strictObject({ roleId: id }),
      response: { 200: workspaceMember },
    },
  },

  removeWorkspaceMember: {
    method: "DELETE",
    url: "/api/organizations/current/workspaces/:number/members/:userId",
    schema: {
      params: memberParams,
      response: { 204: z.undefined() },
    },
  },

  // The workspace's slice of the access history, newest first, for those
  // who may manage its members.
  workspaceHistory: {
    method: "GET",
    url: "/api/organizations/current/workspaces/:number/history",
    schema: {
      params: workspaceParams,
      querystring: z.strictObject(pageQuery),
      response: { 200: accessHistoryPage },
    },
  },

  // Owners and admins only (#105, decision 4). `permissions` are the
  // declared workspace-scoped permissions, by module, for the grid.
  listWorkspaceRoles: {
    method: "GET",
    url: "/api/organizations/current/workspace-roles",
    schema: {
      response: {
        200: z.object({
          roles: z.array(workspaceRole),
          permissions: z.array(
            z.object({ key: z.string(), moduleId: z.string() }),
          ),
        }),
      },
    },
  },

  /** A new role, holding the permissions of `copyFrom` when given. */
  createWorkspaceRole: {
    method: "POST",
    url: "/api/organizations/current/workspace-roles",
    schema: {
      body: z.strictObject({ name: roleName, copyFrom: id.optional() }),
      response: { 201: workspaceRole },
    },
  },

  /** Renames, archives or restores a role. Roles are never deleted. */
  updateWorkspaceRole: {
    method: "PATCH",
    url: "/api/organizations/current/workspace-roles/:roleId",
    schema: {
      params: roleParams,
      body: z.strictObject({
        name: roleName.optional(),
        archived: z.boolean().optional(),
      }),
      response: { 200: workspaceRole },
    },
  },

  /**
   * Grants and revokes permissions. Every key must be a declared
   * workspace-scoped permission.
   */
  changeRolePermissions: {
    method: "PATCH",
    url: "/api/organizations/current/workspace-roles/:roleId/permissions",
    schema: {
      params: roleParams,
      body: z.strictObject({
        grant: z
          .array(permissionKey)
          .max(ROLE_PERMISSION_CHANGE_MAX)
          .optional(),
        revoke: z
          .array(permissionKey)
          .max(ROLE_PERMISSION_CHANGE_MAX)
          .optional(),
      }),
      response: { 200: workspaceRole },
    },
  },

  // Owners and admins only: every access change, newest first, or one
  // workspace's (by number) or one role's.
  listAccessHistory: {
    method: "GET",
    url: "/api/organizations/current/access-history",
    schema: {
      querystring: z.strictObject({
        ...pageQuery,
        workspace: workspaceNumber.optional(),
        role: id.optional(),
      }),
      response: { 200: accessHistoryPage },
    },
  },
});
