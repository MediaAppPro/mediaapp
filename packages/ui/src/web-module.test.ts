import {
  WebModuleDefinitionError,
  defineWebModule,
  webModuleMessageKeys,
  webModuleMessageProblems,
} from "./web-module.ts";

const messages = {
  en: async () => ({}),
  ar: async () => ({}),
};

describe("defineWebModule", () => {
  it("accepts a valid manifest and returns it", () => {
    const manifest = {
      id: "projects",
      navigation: [
        {
          key: "projects.nav.tasks",
          path: "/projects/tasks",
          permission: "projects.task.read",
        },
        { key: "projects.nav.home", path: "/projects" },
      ],
      messages,
    };
    expect(defineWebModule(manifest)).toBe(manifest);
  });

  it("refuses keys, paths and permissions outside the module", () => {
    expect(() =>
      defineWebModule({
        id: "projects",
        navigation: [
          { key: "nav.tasks", path: "/tasks", permission: "billing.read" },
          {
            key: "nav.tasks",
            description: "nav.tasks.description",
            path: "/projectsx",
          },
        ],
        messages,
      }),
    ).toThrow(
      [
        'web module "projects" navigation key "nav.tasks" must start with "projects."',
        'web module "projects" navigation path "/tasks" must be under "/projects"',
        'web module "projects" navigation permission "billing.read" must start with "projects."',
        'web module "projects" navigation key "nav.tasks" must start with "projects."',
        'web module "projects" lists navigation key "nav.tasks" twice',
        'web module "projects" navigation description "nav.tasks.description" must start with "projects."',
        'web module "projects" navigation path "/projectsx" must be under "/projects"',
      ].join("; "),
    );
  });

  it("needs messages in both languages and a kebab id", () => {
    expect(() =>
      defineWebModule({
        id: "projects",
        messages: { en: messages.en } as never,
      }),
    ).toThrow('web module "projects" has no messages for "ar"');
    expect(() => defineWebModule({ id: "Projects", messages })).toThrow(
      WebModuleDefinitionError,
    );
  });

  it("refuses an id core keeps for its own pages, such as w for /w/<number>", () => {
    for (const id of ["w", "invite", "inbox", "settings", "items"]) {
      expect(() => defineWebModule({ id, messages })).toThrow(
        `web module id "${id}" is reserved for core`,
      );
    }
  });

  it("refuses item panels outside the module", () => {
    const load = async () => ({ default: () => null });
    expect(
      defineWebModule({
        id: "projects",
        itemPanels: [{ key: "projects.panel.steps", load }],
        messages,
      }).itemPanels,
    ).toHaveLength(1);
    expect(() =>
      defineWebModule({
        id: "projects",
        itemPanels: [
          { key: "panel.steps", permission: "billing.read", load },
          { key: "panel.steps", load: undefined as never },
        ],
        messages,
      }),
    ).toThrow(
      [
        'web module "projects" item panel key "panel.steps" must start with "projects."',
        'web module "projects" item panel permission "billing.read" must start with "projects."',
        'web module "projects" item panel key "panel.steps" must start with "projects."',
        'web module "projects" lists item panel key "panel.steps" twice',
        'web module "projects" item panel "panel.steps" has no loader',
      ].join("; "),
    );
  });

  it("refuses notification types that are not lower-case snake or have no link", () => {
    const to = () => "/projects/tasks";
    expect(
      defineWebModule({
        id: "projects",
        notifications: { task_assigned: { to } },
        messages,
      }).notifications,
    ).toHaveProperty("task_assigned");
    expect(() =>
      defineWebModule({
        id: "projects",
        notifications: {
          TaskAssigned: { to },
          [`t${"x".repeat(63)}`]: { to },
          task_due: {} as never,
        },
        messages,
      }),
    ).toThrow(
      [
        'web module "projects" notification type "TaskAssigned" must be lower-case snake, at most 63 characters',
        `web module "projects" notification type "t${"x".repeat(63)}" must be lower-case snake, at most 63 characters`,
        'web module "projects" notification type "task_due" has no link',
      ].join("; "),
    );
  });

  it("names the messages a manifest needs, and finds the missing ones", async () => {
    const manifest = defineWebModule({
      id: "projects",
      navigation: [
        {
          key: "projects.nav.tasks",
          description: "projects.nav.tasks.description",
          path: "/projects/tasks",
        },
        // A description is optional: nothing is asked for this one.
        { key: "projects.nav.boards", path: "/projects/boards" },
      ],
      notifications: { task_assigned: { to: () => "/projects/tasks" } },
      messages: {
        en: async () => ({
          "projects.nav.tasks": "Tasks",
          "projects.nav.tasks.description": "What is planned.",
          "projects.nav.boards": "Boards",
          "projects.notifications.task_assigned_one":
            "{{actor}} assigned you a task",
          "projects.notifications.task_assigned_other":
            "{{actor}} assigned you {{count}} tasks",
          "projects.notifications.task_assigned.label":
            "A task is assigned to me",
        }),
        ar: async () => ({
          default: {
            "projects.nav.tasks": "المهام",
            "projects.nav.boards": "اللوحات",
          },
        }),
      },
    });
    expect(webModuleMessageKeys(manifest)).toEqual([
      "projects.nav.tasks",
      "projects.nav.tasks.description",
      "projects.nav.boards",
      "projects.notifications.task_assigned",
      "projects.notifications.task_assigned.label",
    ]);
    expect(await webModuleMessageProblems(manifest)).toEqual([
      'web module "projects" has no "projects.nav.tasks.description" in "ar"',
      'web module "projects" has no "projects.notifications.task_assigned" in "ar"',
      'web module "projects" has no "projects.notifications.task_assigned.label" in "ar"',
    ]);
  });
});
