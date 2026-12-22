import type { Bootstrap } from "@mediaapp/shared";
import type { NavigationIcon, WebModule } from "@mediaapp/ui";

export interface NavigationItem {
  moduleId: string;
  key: string;
  /** Message key of the line on what it is for. */
  description?: string;
  path: string;
  icon?: NavigationIcon;
}

/**
 * The navigation for a user: entries of enabled modules, in installation
 * order, without those whose permission the user lacks.
 */
export function navigationFor(
  modules: readonly WebModule[],
  bootstrap: Pick<Bootstrap, "modules" | "permissions">,
): NavigationItem[] {
  const enabled = new Set(bootstrap.modules);
  const granted = new Set(bootstrap.permissions);
  return modules
    .filter((module) => enabled.has(module.id))
    .flatMap((module) =>
      (module.navigation ?? [])
        .filter(
          (entry) =>
            entry.permission === undefined || granted.has(entry.permission),
        )
        .map((entry) => ({
          moduleId: module.id,
          key: entry.key,
          ...(entry.description ? { description: entry.description } : {}),
          path: entry.path,
          ...(entry.icon ? { icon: entry.icon } : {}),
        })),
    );
}
