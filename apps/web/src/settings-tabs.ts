// Which settings a person is shown the way to (#151): only the pages where
// they have something to do. It decides what the navigation offers and
// nothing else: each page and the server still check who may open it.
import {
  type Role,
  type VisibleWorkspace,
  WORKFLOW_PERMISSIONS,
} from "@mediaapp/shared";
import { useRouteContext } from "@tanstack/react-router";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import { isAdmin } from "./module-admin.ts";
import { workspaceManagement } from "./shell/workspace-switcher.tsx";
import { workspaceName } from "./workspace-admin.ts";

/** A tab of the settings: a page and its name. */
export interface SettingsTab {
  to: string;
  label: string;
}

/** What the tabs depend on, all of it in the bootstrap answer. */
export interface SettingsViewer {
  role: Role;
  /** Whether they are the organization's primary owner. */
  primaryOwner: boolean;
  /** What the user may do: core's permissions and enabled modules'. */
  permissions: readonly string[];
  /** Whether the user sees the install's email status. */
  emailSettings: boolean;
  /** Whether they lead a team that is not archived. */
  leadsTeam: boolean;
  workspaces: readonly VisibleWorkspace[];
  /** The numbers of the workspaces whose members they manage. */
  manageMembersIn: readonly number[];
}

/**
 * The tabs of the settings for one person, in order:
 *
 * - owners and admins: every one, but Modules for the primary owner only;
 * - whoever holds `workflows.manage`: Workflows;
 * - someone who manages the members of a workspace: Teams, and the members
 *   page of each workspace they manage, by the workspace's name;
 * - a team's lead: Teams;
 * - anyone else: none, and Settings is not shown.
 */
export function settingsTabs(
  t: TFunction,
  viewer: SettingsViewer,
): SettingsTab[] {
  const teams = { to: "/settings/teams", label: t("app.teams.title") };
  const workflows = viewer.permissions.includes(WORKFLOW_PERMISSIONS.manage)
    ? [{ to: "/settings/workflows", label: t("app.workflows.title") }]
    : [];
  if (isAdmin(viewer.role)) {
    return [
      { to: "/settings/organization", label: t("app.organization.title") },
      { to: "/settings/members", label: t("app.members.title") },
      teams,
      { to: "/settings/workspaces", label: t("app.workspaces.title") },
      { to: "/settings/roles", label: t("app.roles.title") },
      ...workflows,
      ...(viewer.primaryOwner
        ? [{ to: "/settings/modules", label: t("app.modules.title") }]
        : []),
      {
        to: "/settings/notifications",
        label: t("app.notifications.rules.title"),
      },
      { to: "/settings/access-history", label: t("app.access.title") },
      ...(viewer.emailSettings
        ? [{ to: "/settings/email", label: t("app.email.title") }]
        : []),
    ];
  }
  const managed = workspaceManagement(viewer).members;
  if (!viewer.leadsTeam && managed.length === 0) return workflows;
  return [
    teams,
    ...managed.map((workspace) => ({
      to: `/settings/workspaces/${workspace.number}`,
      label: workspaceName(t, workspace),
    })),
    ...workflows,
  ];
}

/**
 * The page "Settings" opens: the members for owners and admins, the first
 * tab for anyone else, or null for someone who is not shown Settings.
 */
export function settingsHome(
  role: Role,
  tabs: readonly SettingsTab[],
): string | null {
  return isAdmin(role) ? "/settings/members" : (tabs[0]?.to ?? null);
}

/** The signed-in person's tabs. */
export function useSettingsTabs(): SettingsTab[] {
  const { t } = useTranslation();
  return settingsTabs(t, useRouteContext({ from: "__root__" }));
}
