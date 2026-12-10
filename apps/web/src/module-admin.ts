// Turning an organization's modules on and off, for its owners and admins.
import { type Role, moduleAdminRoutes } from "@mediaapp/shared";
import type { TFunction } from "i18next";
import type { Api } from "./api.ts";

/** An installed module, its state, and the work kept while it was off. */
export interface ModuleState {
  id: string;
  enabled: boolean;
  /** Jobs kept while the module was off, by what happens to them. */
  parked: { expire: number; resume: number; hold: number };
}

/** What can be decided about held jobs: run them, or remove them. */
export type HeldJobsAction = "release" | "discard";

/** Owners and admins manage the organization; the server checks it too. */
export function isAdmin(role: Role): boolean {
  return role === "owner" || role === "admin";
}

/** Every installed module, on or off, in installation order. */
export async function listModules(api: Api): Promise<ModuleState[]> {
  const { modules } = await api(moduleAdminRoutes.listModules);
  return modules;
}

/** Turns a module on or off for the organization. */
export function setModuleEnabled(
  api: Api,
  moduleId: string,
  enabled: boolean,
): Promise<ModuleState> {
  return api(moduleAdminRoutes.setModuleEnabled, {
    params: { moduleId },
    body: { enabled },
  });
}

/** Decides about all held jobs of a module. Answers how many there were. */
export async function decideHeldJobs(
  api: Api,
  moduleId: string,
  action: HeldJobsAction,
): Promise<number> {
  const { count } = await api(moduleAdminRoutes.decideHeldJobs, {
    params: { moduleId },
    body: { action },
  });
  return count;
}

/**
 * A module's name and description, from its own messages: `<id>.name` and
 * `<id>.description`. A module without a name, such as one with no web
 * package, is shown by its id.
 */
export function describeModule(
  t: TFunction,
  moduleId: string,
): { name: string; description?: string } {
  const name = t(`${moduleId}.name`, { ns: moduleId, defaultValue: moduleId });
  const description = t(`${moduleId}.description`, {
    ns: moduleId,
    defaultValue: "",
  });
  return { name, ...(description ? { description } : {}) };
}
