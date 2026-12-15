// What the web app loads after sign-in: the modules enabled for the current
// organization and the user's permissions (module contract, section 15).
import * as z from "zod";
import { id, role } from "./common.ts";
import { moduleId } from "./modules.ts";
import { defineRoutes } from "./routes.ts";

/** A permission key, namespaced by its module id: `projects.task.read`. */
export const permissionKey = z.string().min(3).max(200);

export const bootstrapResponse = z.object({
  orgId: id,
  role,
  /** Enabled modules, in installation order. */
  modules: z.array(moduleId).max(1000),
  /** The permissions the user has in the organization. */
  permissions: z.array(permissionKey).max(10_000),
  /** Whether the user sees the install's email status (#104). */
  emailSettings: z.boolean(),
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
