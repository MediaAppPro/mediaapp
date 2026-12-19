// The notification types core sends itself (#103), in the same shape a
// module declares its own. Core is always on, so its types are always
// delivered and always listed in a person's notification settings.
import type { ModuleRegistry } from "../modules/registry.ts";
import type { NotificationTypeDeclaration } from "../modules/manifest.ts";
import { CORE_ID } from "../modules/core-permissions.ts";

/**
 * `team_no_lead`: an active team has lost its last lead, whatever the
 * reason; sent to owners and admins, with the team's id in `params.teamId`
 * and its name, as it was then, in `params.team`.
 */
export const CORE_NOTIFICATIONS: Readonly<
  Record<string, NotificationTypeDeclaration>
> = {
  team_no_lead: { default: "on", scope: "organization" },
};

/** The types the sender `moduleId` declares: core's own, or a module's. */
export function notificationTypesOf(
  registry: ModuleRegistry,
  moduleId: string,
): Readonly<Record<string, NotificationTypeDeclaration>> {
  if (moduleId === CORE_ID) return CORE_NOTIFICATIONS;
  return registry.module(moduleId)?.notifications ?? {};
}
