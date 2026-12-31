// The notification types core sends itself (#103), in the same shape a
// module declares its own. Core is always on, so its types are always
// delivered and always listed in a person's notification settings.
import { CORE_NOTIFICATION_KINDS } from "@mediaapp/shared";
import type { ModuleRegistry } from "../modules/registry.ts";
import type { NotificationTypeDeclaration } from "../modules/manifest.ts";
import { CORE_ID } from "../modules/core-permissions.ts";

/**
 * `team_no_lead`: an active team has lost its last lead, whatever the
 * reason; sent to owners and admins, with the team's id in `params.teamId`
 * and its name, as it was then, in `params.team`.
 *
 * The `workflow_*` types are about a running workflow (#173) and are sent by
 * `workflows/notify.ts`, with the item's title in `params.item` and, where
 * they are about a step, its number in `params.step`:
 *
 * - `workflow_step_given`: a step is the recipient's;
 * - `workflow_item_returned`: so is this one, to which the item came back,
 *   with the note of whoever returned it in `params.note`;
 * - `workflow_team_waiting`: a step waits for the recipient's team;
 * - `workflow_needs_manager`: nobody does a step until a manager chooses;
 * - `workflow_step_failed`: a step could not be done, with the reason in
 *   `params.note`, unless its module gave none; a manager runs it again or
 *   goes past it;
 * - `workflow_step_taken`: an exception took the recipient's step, with its
 *   reason in `params.note`;
 * - `workflow_ended`: the workflow of an item they created is done, rejected
 *   or cancelled, as `params.state` says, with the reason in `params.note`.
 *
 * They belong to the organization, as items do: every member can open every
 * item, so whoever can act is told, whatever the item's home workspace. Only
 * `workflow_needs_manager` and `workflow_step_failed` are about that workspace,
 * whose managers act.
 *
 * What each says and where it leads is in shared, for the inbox in the web
 * app too.
 */
export const CORE_NOTIFICATIONS: Readonly<
  Record<keyof typeof CORE_NOTIFICATION_KINDS, NotificationTypeDeclaration>
> = {
  team_no_lead: {
    default: "on",
    scope: "organization",
    kind: CORE_NOTIFICATION_KINDS.team_no_lead,
  },
  workflow_step_given: {
    default: "on",
    scope: "organization",
    kind: CORE_NOTIFICATION_KINDS.workflow_step_given,
  },
  workflow_item_returned: {
    default: "on",
    scope: "organization",
    kind: CORE_NOTIFICATION_KINDS.workflow_item_returned,
  },
  workflow_team_waiting: {
    default: "on",
    scope: "organization",
    kind: CORE_NOTIFICATION_KINDS.workflow_team_waiting,
  },
  workflow_needs_manager: {
    default: "on",
    scope: "workspace",
    kind: CORE_NOTIFICATION_KINDS.workflow_needs_manager,
  },
  workflow_step_failed: {
    default: "on",
    scope: "workspace",
    kind: CORE_NOTIFICATION_KINDS.workflow_step_failed,
  },
  workflow_step_taken: {
    default: "on",
    scope: "organization",
    kind: CORE_NOTIFICATION_KINDS.workflow_step_taken,
  },
  workflow_ended: {
    default: "on",
    scope: "organization",
    kind: CORE_NOTIFICATION_KINDS.workflow_ended,
  },
};

/** The types the sender `moduleId` declares: core's own, or a module's. */
export function notificationTypesOf(
  registry: ModuleRegistry,
  moduleId: string,
): Readonly<Record<string, NotificationTypeDeclaration>> {
  if (moduleId === CORE_ID) return CORE_NOTIFICATIONS;
  return registry.module(moduleId)?.notifications ?? {};
}
