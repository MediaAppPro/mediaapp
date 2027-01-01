// Made-up notifications for layout.html, from the made-up studio module and
// from core: today's, yesterday's and older ones, read and unread, several
// about the same thing, long titles in both scripts. Every name is invented.
import type {
  Notification,
  NotificationRule,
  VisibleWorkspace,
} from "@mediaapp/shared";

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

/** Core's, about the workflow of an item: with a long reason in one. */
const workflowRows: [
  type: string,
  actor: number | null,
  task: number,
  hours: number,
  params: Record<string, string | number>,
][] = [
  ["step_given", 1, 0, 2, { step: 3 }],
  [
    "item_returned",
    0,
    2,
    4,
    {
      step: 2,
      note: "The questions for the second half repeat the first. Please bring them to eight, and check the names of the two guests from the north before it comes back.",
    },
  ],
  ["team_waiting", 2, 1, 6, { step: 4 }],
  ["needs_manager", 3, 3, 27, { step: 2, stepName: "Facts" }],
  [
    "step_failed",
    null,
    2,
    28,
    { step: 3, note: "The shelf “North” is full: 12 of 48 files are copied." },
  ],
  ["step_taken", 1, 1, 29, { step: 5, note: "النسخة النهائية مطلوبة اليوم" }],
  ["ended", 0, 3, 31, { state: "done" }],
];

const studioNotifications: Notification[] = rows.map(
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

export const notifications: Notification[] = [
  ...studioNotifications,
  ...workflowRows.map(
    ([type, actor, task, hours, params], index): Notification => ({
      id: uuid(rows.length + index),
      type: `core.workflow_${type}`,
      moduleId: "core",
      actorId: actor === null ? null : member(actor),
      params: { item: TASKS[task] ?? "", ...params },
      target: { route: "item", params: { itemId: uuid(100 + task) } },
      groupKey: `core.item:${uuid(100 + task)}`,
      workspace: null,
      workspaceHidden: false,
      createdAt: hoursAgo(hours),
      readAt: null,
    }),
  ),
].sort((a, b) => b.createdAt.localeCompare(a.createdAt));

const MANAGERS_TYPES: ReadonlySet<string> = new Set([
  "core.workflow_needs_manager",
  "core.workflow_step_failed",
]);

/**
 * The same notifications in an organization with several workspaces: from
 * the ones in `workspaces`, in turn, every fourth from one the viewer cannot
 * open any more. Of core's, only those that a workspace's managers get are
 * about one.
 */
export function notificationsIn(
  workspaces: readonly VisibleWorkspace[],
): Notification[] {
  return notifications.map((notification, index) => {
    if (
      notification.moduleId === "core" &&
      !MANAGERS_TYPES.has(notification.type)
    ) {
      return notification;
    }
    const from = workspaces[index % workspaces.length];
    if (index % 4 === 3 || !from) {
      return { ...notification, workspace: null, workspaceHidden: true };
    }
    const { number, key, name } = from;
    return { ...notification, workspace: { number, key, name } };
  });
}

/** Core's types and the studio module's, with the organization's rules. */
const typeRules: [
  type: string,
  moduleId: string,
  inbox: NotificationRule,
  email: NotificationRule,
][] = [
  ["team_no_lead", "core", "required", "optional"],
  ["workflow_step_given", "core", "on", "on"],
  ["workflow_item_returned", "core", "required", "required"],
  ["workflow_team_waiting", "core", "on", "optional"],
  ["workflow_needs_manager", "core", "on", "optional"],
  ["workflow_step_failed", "core", "on", "optional"],
  ["workflow_step_taken", "core", "off", "off"],
  ["workflow_ended", "core", "on", "off"],
  ["task_assigned", "studio", "on", "optional"],
  ["review_requested", "studio", "on", "optional"],
  ["comment_added", "studio", "on", "optional"],
  ["due_soon", "studio", "optional", "optional"],
  ["task_changed", "studio", "optional", "off"],
];

/** The rules, as the server lists them for the organization. */
export const notificationRules = {
  channels: ["inbox", "email"],
  // The line that says so is on both pages.
  emailConfigured: false,
  summaries: { hour: 8, timeZone: "UTC", weekday: 1 },
  types: typeRules.map(([type, moduleId, inbox, email]) => ({
    type: `${moduleId}.${type}`,
    moduleId,
    rules: { inbox, email },
  })),
};

const settingUnder = (rule: NotificationRule) => ({
  enabled: rule === "on" || rule === "required",
  fixed: rule === "required" || rule === "off",
});

/** The same, as the server lists them for one person. */
export const notificationSettings = {
  channels: notificationRules.channels,
  types: notificationRules.types.map(({ type, moduleId, rules }) => ({
    type,
    moduleId,
    settings: {
      inbox: settingUnder(rules.inbox),
      email: settingUnder(rules.email),
    },
  })),
  emailFrequency: "each" as const,
  emailConfigured: notificationRules.emailConfigured,
};

export const mutes = [
  { groupKey: "task-2", createdAt: hoursAgo(20) },
  { groupKey: "task-gone", createdAt: hoursAgo(300) },
];
