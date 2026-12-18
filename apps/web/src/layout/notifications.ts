// Made-up notifications for layout.html, from the made-up studio module:
// today's, yesterday's and older ones, read and unread, several about the
// same task, long titles in both scripts. Every name is invented.
import type { Notification, VisibleWorkspace } from "@mediaapp/shared";

const uuid = (n: number) =>
  `0198f2c4-7b8e-7a51-9b3c-74${String(n).padStart(10, "0")}`;

/** The members of main.tsx's made-up organization, by their place. */
const member = (index: number) => `0198f2c4-7b8e-7a51-9b3c-2f4d6e8a0c2${index}`;

const hoursAgo = (hours: number) =>
  new Date(Date.now() - hours * 3_600_000).toISOString();

const TASKS = [
  "The Morning Magazine · Episode 15 · Rough cut",
  "المجلة الصباحية · الحلقة 16 · المونتاج الأولي",
  "Conversations from the Northern Studio with Guests from Everywhere · Guest list and the questions for the second half of the season",
  "Promo for the winter schedule",
];

const rows: [
  type: string,
  actor: number | null,
  task: number,
  hours: number,
  read: boolean,
][] = [
  ["task_assigned", 0, 0, 0.2, false],
  ["comment_added", 1, 1, 0.5, false],
  ["comment_added", 3, 1, 1, false],
  ["review_requested", 1, 2, 3, false],
  ["due_soon", null, 3, 5, true],
  ["task_changed", 2, 0, 26, false],
  ["comment_added", 0, 2, 28, true],
  ["task_assigned", 3, 3, 30, true],
  ["review_requested", 0, 1, 75, true],
  ["task_changed", 1, 2, 98, true],
];

export const notifications: Notification[] = rows.map(
  ([type, actor, task, hours, read], index) => ({
    id: uuid(index),
    type: `studio.${type}`,
    moduleId: "studio",
    actorId: actor === null ? null : member(actor),
    params: { task: TASKS[task] ?? "" },
    target: { route: "task", params: { taskId: `task-${task}` } },
    groupKey: `task-${task}`,
    workspace: null,
    workspaceHidden: false,
    createdAt: hoursAgo(hours),
    readAt: read ? hoursAgo(hours - 0.1) : null,
  }),
);

/**
 * The same notifications in an organization with several workspaces: from
 * the ones in `workspaces`, in turn, every fourth from one the viewer cannot
 * open any more.
 */
export function notificationsIn(
  workspaces: readonly VisibleWorkspace[],
): Notification[] {
  return notifications.map((notification, index) => {
    const from = workspaces[index % workspaces.length];
    if (index % 4 === 3 || !from) {
      return { ...notification, workspace: null, workspaceHidden: true };
    }
    const { number, key, name } = from;
    return { ...notification, workspace: { number, key, name } };
  });
}

/** The studio module's types, as the server lists them for the user. */
export const notificationTypes = [
  ["task_assigned", "on", true],
  ["review_requested", "on", true],
  ["comment_added", "on", true],
  ["due_soon", "on", false],
  ["task_changed", "off", false],
].map(([type, preference, enabled]) => ({
  type: `studio.${String(type)}`,
  moduleId: "studio",
  default: preference as "on" | "off",
  enabled: enabled as boolean,
}));

export const mutes = [
  { groupKey: "task-2", createdAt: hoursAgo(20) },
  { groupKey: "task-gone", createdAt: hoursAgo(300) },
];
