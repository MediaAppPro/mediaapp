import { isModuleId } from "./manifest.ts";

/**
 * The PostgreSQL schema that holds a module's tables. Hyphens become
 * underscores so the name never needs quoting: `work-monitoring` owns the
 * schema `work_monitoring`. Ids stay kebab everywhere else (routes,
 * permission keys, step names). This is the only place the mapping happens.
 */
export function moduleSchemaName(moduleId: string): string {
  if (!isModuleId(moduleId)) {
    throw new TypeError(`invalid module id: ${JSON.stringify(moduleId)}`);
  }
  return moduleId.replaceAll("-", "_");
}
