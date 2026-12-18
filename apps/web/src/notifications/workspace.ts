// The workspace a notification is about, in the inbox (#105, section 7).
// With several workspaces, a notification from one shows its name, and
// opening it switches to that workspace first. One the viewer cannot open
// is "Another workspace", and opening it does not switch. Nothing is drawn
// while the viewer can open one workspace only.
import type { Notification, VisibleWorkspace } from "@mediaapp/shared";
import type { TFunction } from "i18next";
import { workspaceName } from "../workspace-admin.ts";
import {
  openWorkspaces,
  pathInWorkspace,
  workspaceNumberIn,
} from "../workspace-choice.ts";

/** The label under a notification's line, or null for none. */
export function notificationPlace(
  t: TFunction,
  notification: Pick<Notification, "workspace" | "workspaceHidden">,
  workspaces: readonly VisibleWorkspace[],
): string | null {
  if (notification.workspaceHidden) return t("app.inbox.another_workspace");
  if (!notification.workspace || openWorkspaces(workspaces).length < 2) {
    return null;
  }
  return workspaceName(t, notification.workspace);
}

/** Where opening a notification leads. */
export interface Destination {
  /** The app path, or null when it leads nowhere. */
  link: string | null;
  /**
   * The workspace to switch to before going there, by id, for a link to a
   * page of the organization's; a module's page names it in its address.
   */
  switchTo?: string;
}

/**
 * Where opening `notification` leads: its link in the workspace it is
 * about, when the viewer can open that one. A module's page carries the
 * workspace's number in its address (`/w/2/...`), so going there switches;
 * any other page is reached after switching. A hidden workspace, or none,
 * leaves the link as it is.
 */
export function notificationDestination(input: {
  link: string | null;
  notification: Pick<
    Notification,
    "moduleId" | "workspace" | "workspaceHidden"
  >;
  workspaces: readonly VisibleWorkspace[];
  current?: Pick<VisibleWorkspace, "id">;
}): Destination {
  const { link, notification } = input;
  const about = notification.workspace;
  if (link === null || notification.workspaceHidden || !about) return { link };
  const target = openWorkspaces(input.workspaces).find(
    (one) => one.number === about.number,
  );
  if (!target) return { link };
  if (workspaceNumberIn(link) !== undefined) {
    return { link: pathInWorkspace(link, target.number) };
  }
  // A module's page: `/<id>`, or under it.
  const page = `/${notification.moduleId}`;
  const rest = link.slice(page.length);
  if (link.startsWith(page) && (rest === "" || /^[/?#]/.test(rest))) {
    return { link: `/w/${target.number}${link}` };
  }
  return target.id === input.current?.id
    ? { link }
    : { link, switchTo: target.id };
}
