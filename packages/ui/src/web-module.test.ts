import { WebModuleDefinitionError, defineWebModule } from "./web-module.ts";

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
          { key: "nav.tasks", path: "/projectsx" },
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
});
