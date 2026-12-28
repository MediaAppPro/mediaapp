// Request and response schemas for turning modules on and off in the current
// organization, and for deciding about held jobs.
import * as z from "zod";
import { id } from "./common.ts";
import { defineRoutes } from "./routes.ts";

/** A module id: lower-case kebab, at most 63 characters. */
export const moduleId = z
  .string()
  .max(63)
  .regex(/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/);

/**
 * Ids no module may take: schema names PostgreSQL or core already uses, the
 * names of capabilities core declares or provides, whose permission keys
 * and search sources are core's, the names of core's own features, and the
 * first part of core's own pages in the web app (`/w/<number>/...`,
 * `/settings/...` and the invitation link `/invite` included), where a
 * module's pages (`/<id>`) would collide with them. The
 * server manifest check and the web module check both refuse them.
 */
export const RESERVED_MODULE_IDS: readonly string[] = [
  "account",
  "auth",
  "core",
  "drizzle",
  "inbox",
  "information-schema",
  "invite",
  "items",
  "notifications",
  "programmes",
  "public",
  "search",
  "settings",
  "trash",
  "w",
  "workflows",
  "workspace",
  "workspaces",
];

const count = z.number().int().nonnegative();

/** An installed module, its state and its pending work. */
const moduleState = z.object({
  id: moduleId,
  enabled: z.boolean(),
  /** Jobs kept while the module was disabled, by whenDisabled policy. */
  parked: z.object({ expire: count, resume: count, hold: count }),
});

const moduleParams = z.strictObject({ moduleId });

export const moduleAdminRoutes = defineRoutes({
  listModules: {
    method: "GET",
    url: "/api/organizations/current/modules",
    schema: {
      response: { 200: z.object({ modules: z.array(moduleState) }) },
    },
  },

  setModuleEnabled: {
    method: "PUT",
    url: "/api/organizations/current/modules/:moduleId",
    schema: {
      params: moduleParams,
      body: z.strictObject({ enabled: z.boolean() }),
      response: { 200: moduleState },
    },
  },

  decideHeldJobs: {
    method: "POST",
    url: "/api/organizations/current/modules/:moduleId/held-jobs",
    schema: {
      params: moduleParams,
      body: z.strictObject({
        action: z.enum(["release", "discard"]),
        /** The jobs to decide about; all held jobs when omitted. */
        ids: z.array(id).min(1).max(100).optional(),
      }),
      response: { 200: z.object({ count }) },
    },
  },
});
