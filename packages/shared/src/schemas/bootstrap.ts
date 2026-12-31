// What the web app loads after sign-in: the modules enabled for the current
// organization, the user's permissions and the workspaces they can open
// (module contract, sections 15 and 20).
import * as z from "zod";
import { id, role } from "./common.ts";
import { moduleId } from "./modules.ts";
import { defineRoutes } from "./routes.ts";
import { currentWorkspace, visibleWorkspace } from "./workspaces.ts";

/** A permission key, namespaced by its module id: `projects.task.read`. */
export const permissionKey = z.string().min(3).max(200);

export const bootstrapResponse = z.object({
  orgId: id,
  /** The organization's name. */
  orgName: z.string(),
  role,
  /** Whether the user is the organization's primary owner (#176). */
  primaryOwner: z.boolean(),
  /** Enabled modules, in installation order. */
  modules: z.array(moduleId).max(1000),
  /**
   * The permissions the user has: the organization-scoped ones, and the
   * workspace-scoped ones they hold in the current workspace.
   */
  permissions: z.array(permissionKey).max(10_000),
  /**
   * The workspaces the user can open, in their order: their own, or every
   * one for owners and admins; none for a member in no workspace. A
   * workspace they cannot open is never listed.
   */
  workspaces: z.array(visibleWorkspace).max(10_000),
  /**
   * The workspace the request named in its workspace header, or null when
   * it named none.
   */
  workspace: currentWorkspace.nullable(),
  /**
   * The numbers of the listed workspaces whose members the user may manage:
   * every one for owners and admins, otherwise those where they hold
   * `workspace.members.manage`.
   */
  manageMembersIn: z.array(z.number().int().min(0)).max(10_000),
  /**
   * Whether the user leads a team that is not archived. The web app shows
   * such a member the Teams settings; it grants nothing.
   */
  leadsTeam: z.boolean(),
  /**
   * Whether the organization has more than one open (not archived)
   * workspace, for every member, including one who can open only some of
   * them. Nothing else about the workspaces they cannot open is given.
   */
  severalWorkspaces: z.boolean(),
  /** Whether the user sees the install's email status (#104). */
  emailSettings: z.boolean(),
  /**
   * The id of the build the server runs (#49), which the web app compares
   * with its own. Absent in a development build.
   */
  build: id.optional(),
});

export type Bootstrap = z.infer<typeof bootstrapResponse>;

export const bootstrapRoutes = defineRoutes({
  getBootstrap: {
    method: "GET",
    url: "/api/organizations/current/bootstrap",
    schema: {
      response: { 200: bootstrapResponse },
    },
  },
});
