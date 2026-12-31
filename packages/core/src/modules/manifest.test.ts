import { CORE_PERMISSIONS } from "./core-permissions.ts";
import {
  type ModuleManifest,
  ModuleDefinitionError,
  defineModule,
  permissionProblems,
  validateManifest,
} from "./manifest.ts";

const run = () => undefined;

/** Builds a manifest that bypasses the compile-time checks, as plain JS could. */
const loose = (manifest: Record<string, unknown>) =>
  manifest as unknown as ModuleManifest;

describe("defineModule", () => {
  it("returns a valid manifest unchanged", () => {
    const manifest = {
      id: "projects",
      provides: { "work-items": () => ({}) },
      uses: ["assets"],
      publishes: ["task_status"],
      reads: ["review.approvals", "work-monitoring.daily_hours"],
      permissions: [
        {
          key: "projects.task.create",
          scope: "workspace",
          defaultRoles: ["manager", "contributor"],
        },
      ],
      events: {
        emits: ["work-items.task.created"],
        subscribes: { "assets.asset.deleted": run },
      },
      jobs: {
        "projects.reminders": {
          run,
          whenDisabled: "expire",
          expireAfter: "7d",
        },
        "projects.transfer": { run, whenDisabled: "resume" },
        "projects.publish": { run, whenDisabled: "hold" },
      },
      migrations: new URL("./migrations/", import.meta.url),
    } satisfies ModuleManifest;

    expect(defineModule(manifest)).toBe(manifest);
  });

  it("throws ModuleDefinitionError listing every problem", () => {
    const define = () =>
      defineModule({
        id: "projects",
        permissions: [
          { key: "tasks.create", scope: "organization", defaultRoles: [] },
        ],
        uses: ["Assets"],
      });
    expect(define).toThrow(ModuleDefinitionError);
    expect(define).toThrow("tasks.create");
    expect(define).toThrow("Assets");
  });
});

describe("validateManifest", () => {
  describe("id", () => {
    const valid = ["projects", "work-monitoring", "a1", "mam2-archive"];
    for (const id of valid) {
      it(`accepts "${id}"`, () => {
        expect(validateManifest({ id })).toEqual([]);
      });
    }

    const invalid = [
      "Projects",
      "work_monitoring",
      "-projects",
      "projects-",
      "work--monitoring",
      "1projects",
      "",
      "a".repeat(64),
      "core",
      "auth",
      "public",
      "drizzle",
      "information-schema",
      "items",
      "notifications",
      "programmes",
      "search",
      "settings",
      "trash",
      "workspace",
      "workspaces",
      "pg-stats",
      // Core's own pages in the web app.
      "inbox",
      "account",
      // The page an invitation link opens.
      "invite",
      // The first part of workspace-level pages, `/w/<number>/...`.
      "w",
    ];
    for (const id of invalid) {
      it(`rejects ${JSON.stringify(id)}`, () => {
        expect(validateManifest({ id })).toHaveLength(1);
      });
    }

    it("rejects a missing id", () => {
      expect(validateManifest(loose({}))).toHaveLength(1);
    });
  });

  it("requires permission keys to start with the module id", () => {
    const problems = validateManifest({
      id: "projects",
      permissions: [
        {
          key: "projects.task.read",
          scope: "organization",
          defaultRoles: ["member"],
        },
        { key: "projectsx.task.read", scope: "organization", defaultRoles: [] },
        { key: "review.item.read", scope: "organization", defaultRoles: [] },
      ],
    });
    expect(problems).toHaveLength(2);
  });

  it("rejects a permission declared twice", () => {
    const permission = {
      key: "projects.task.read",
      scope: "organization",
      defaultRoles: [],
    } as const;
    expect(
      validateManifest({
        id: "projects",
        permissions: [permission, permission],
      }),
    ).toHaveLength(1);
  });

  describe("permission scope", () => {
    const withPermission = (permission: Record<string, unknown>) =>
      loose({ id: "projects", permissions: [permission] });

    it("refuses a permission that declares no scope", () => {
      const manifest = withPermission({
        key: "projects.task.read",
        defaultRoles: ["member"],
      });
      expect(validateManifest(manifest)).toEqual([
        'module "projects" permission "projects.task.read" must declare scope as "organization" or "workspace"',
      ]);
      expect(() => defineModule(manifest)).toThrow(ModuleDefinitionError);
    });

    it("refuses an unknown scope", () => {
      const manifest = withPermission({
        key: "projects.task.read",
        scope: "team",
        defaultRoles: ["member"],
      });
      expect(validateManifest(manifest)).toHaveLength(1);
      expect(() => defineModule(manifest)).toThrow(ModuleDefinitionError);
    });

    it("accepts both scopes with the roles of each", () => {
      expect(
        validateManifest({
          id: "projects",
          permissions: [
            {
              key: "projects.task.read",
              scope: "workspace",
              defaultRoles: ["manager", "contributor", "reviewer"],
            },
            {
              key: "projects.template.manage",
              scope: "organization",
              defaultRoles: ["admin"],
            },
          ],
        }),
      ).toEqual([]);
    });

    it("refuses default roles that do not belong to the scope", () => {
      const problems = validateManifest({
        id: "projects",
        permissions: [
          {
            key: "projects.task.read",
            scope: "workspace",
            defaultRoles: ["member"],
          },
          {
            key: "projects.template.manage",
            scope: "organization",
            defaultRoles: ["manager"],
          },
        ],
      });
      expect(problems).toHaveLength(2);
      expect(problems[0]).toContain('"manager", "contributor", "reviewer"');
    });

    it("refuses default roles that are not a list", () => {
      expect(
        validateManifest(
          withPermission({
            key: "projects.task.read",
            scope: "workspace",
            defaultRoles: "manager",
          }),
        ),
      ).toHaveLength(1);
    });

    it("refuses a workspace default that leaves out manager, naming the permission", () => {
      for (const defaultRoles of [
        ["contributor"],
        ["reviewer"],
        ["contributor", "reviewer"],
      ]) {
        expect(
          validateManifest(
            withPermission({
              key: "projects.task.edit",
              scope: "workspace",
              defaultRoles,
            }),
          ),
        ).toEqual([
          `module "projects" permission "projects.task.edit" gives ${defaultRoles.map((role) => `"${role}"`).join(", ")} by default, so defaultRoles must also name "manager"`,
        ]);
      }
      expect(() =>
        defineModule(
          withPermission({
            key: "projects.task.edit",
            scope: "workspace",
            defaultRoles: ["reviewer"],
          }),
        ),
      ).toThrow(ModuleDefinitionError);
    });

    it("accepts a workspace default that names manager, or no default at all", () => {
      for (const defaultRoles of [
        [],
        ["manager"],
        ["manager", "contributor"],
        ["manager", "reviewer"],
      ]) {
        expect(
          validateManifest(
            withPermission({
              key: "projects.task.edit",
              scope: "workspace",
              defaultRoles,
            }),
          ),
        ).toEqual([]);
      }
    });

    it("holds for core's own permissions", () => {
      for (const permission of CORE_PERMISSIONS) {
        const prefix = permission.key.split(".", 1)[0] ?? "";
        expect(permissionProblems("core", prefix, [permission])).toEqual([]);
      }
    });
  });

  it("rejects capability names that are not lower-case kebab", () => {
    expect(
      validateManifest({
        id: "projects",
        provides: { workItems: () => ({}) },
        uses: ["asset_store"],
      }),
    ).toHaveLength(2);
  });

  it("rejects a capability listed twice under uses", () => {
    expect(
      validateManifest({ id: "projects", uses: ["assets", "assets"] }),
    ).toHaveLength(1);
  });

  describe("publishes", () => {
    for (const view of [
      "TaskStatus",
      "task-status",
      "projects.task_status",
      "task_status_",
      "1st",
      "",
      "a".repeat(64),
      7,
    ]) {
      it(`rejects ${JSON.stringify(view)}`, () => {
        const [problem, ...rest] = validateManifest(
          loose({ id: "projects", publishes: [view] }),
        );
        expect(problem).toContain(
          `module "projects" publishes ${JSON.stringify(view)}, which must be the name of a view in its own schema`,
        );
        expect(rest).toEqual([]);
      });
    }

    it("rejects a view listed twice, and a value that is not a list", () => {
      expect(
        validateManifest({ id: "projects", publishes: ["tasks", "tasks"] }),
      ).toEqual([
        'module "projects" lists a view under "publishes" more than once',
      ]);
      expect(
        validateManifest(loose({ id: "projects", publishes: "tasks" })),
      ).toEqual([
        'module "projects" must give publishes as a list of view names',
      ]);
    });
  });

  describe("reads", () => {
    for (const entry of [
      "approvals",
      "review.",
      ".approvals",
      "review.approvals.open",
      "Review.approvals",
      "review.Approvals",
      "work_monitoring.hours",
      "",
      null,
    ]) {
      it(`rejects ${JSON.stringify(entry)}`, () => {
        expect(
          validateManifest(loose({ id: "projects", reads: [entry] })),
        ).toEqual([
          `module "projects" reads ${JSON.stringify(entry)}, which must be <module-id>.<view> of another module, such as review.approvals`,
        ]);
      });
    }

    it("accepts the views core publishes, and no other name of core's", () => {
      expect(
        validateManifest({
          id: "projects",
          reads: ["core.workflow_steps_view", "core.items_view"],
        }),
      ).toEqual([]);
      expect(
        validateManifest({ id: "projects", reads: ["core.workflow_steps"] }),
      ).toEqual([
        'module "projects" reads "core.workflow_steps", which core does not publish; its views are core.items_view, core.workflow_steps_view',
      ]);
    });

    it("rejects a view of the module itself", () => {
      expect(
        validateManifest({ id: "projects", reads: ["projects.task_status"] }),
      ).toEqual([
        'module "projects" reads "projects.task_status", a view of its own; reads lists only other modules\' views',
      ]);
    });

    it("rejects a view listed twice, and a value that is not a list", () => {
      expect(
        validateManifest({
          id: "projects",
          reads: ["review.approvals", "review.approvals"],
        }),
      ).toEqual([
        'module "projects" lists a view under "reads" more than once',
      ]);
      expect(
        validateManifest(loose({ id: "projects", reads: "review.approvals" })),
      ).toEqual([
        'module "projects" must give reads as a list of <module-id>.<view>',
      ]);
    });
  });

  it("requires event names of three kebab parts", () => {
    const problems = validateManifest({
      id: "projects",
      provides: { "work-items": () => ({}) },
      events: {
        emits: ["work-items.task.created", "task.created", "a.b.c.d"],
        subscribes: { "Assets.asset.deleted": run },
      },
    });
    expect(problems).toHaveLength(3);
  });

  describe("emits", () => {
    it("accepts events of a capability the module provides", () => {
      expect(
        validateManifest({
          id: "projects",
          provides: { "work-items": () => ({}) },
          events: { emits: ["work-items.task.created"] },
        }),
      ).toEqual([]);
    });

    it("rejects events of a capability the module does not provide", () => {
      for (const name of [
        "projects.task.created",
        "assets.asset.deleted",
        "work-items.task.created",
      ]) {
        const problems = validateManifest({
          id: "projects",
          uses: ["assets", "work-items"],
          events: { emits: [name] },
        });
        expect(problems).toHaveLength(1);
        expect(problems[0]).toContain(name);
      }
    });

    it("rejects an event listed twice", () => {
      expect(
        validateManifest({
          id: "projects",
          provides: { "work-items": () => ({}) },
          events: {
            emits: ["work-items.task.created", "work-items.task.created"],
          },
        }),
      ).toHaveLength(1);
    });
  });

  describe("the events of workflows", () => {
    const events = { subscribes: { "workflows.step.finished": run } };

    it("may be handled by any module, and are only core's", () => {
      expect(validateManifest({ id: "projects", events })).toEqual([]);
      expect(
        validateManifest({
          id: "projects",
          provides: { workflows: () => ({}) },
        }),
      ).toEqual([
        'module "projects" provides "workflows", a name core keeps for the events of workflows',
      ]);
      expect(
        validateManifest({
          id: "projects",
          events: { emits: ["workflows.step.finished"] },
        }),
      ).toHaveLength(1);
    });
  });

  describe("subscribes", () => {
    it("accepts events of a used, a provided or a core capability", () => {
      expect(
        validateManifest(
          {
            id: "projects",
            provides: { "work-items": () => ({}) },
            uses: ["assets"],
            events: {
              subscribes: {
                "assets.asset.deleted": run,
                "work-items.task.created": run,
                "members.member.removed": run,
              },
            },
          },
          ["members"],
        ),
      ).toEqual([]);
    });

    it("rejects events of any other capability", () => {
      const problems = validateManifest({
        id: "projects",
        uses: ["assets"],
        events: {
          subscribes: {
            "review.item.approved": run,
            "members.member.removed": run,
          },
        },
      });
      expect(problems).toHaveLength(2);
      expect(problems[0]).toContain("review.item.approved");
      expect(problems[1]).toContain("members.member.removed");
    });
  });

  describe("jobs", () => {
    it("requires a job key that starts with the module id", () => {
      for (const key of ["reminders", "projectsx.reminders", "review.sync"]) {
        const problems = validateManifest({
          id: "projects",
          jobs: { [key]: { run, whenDisabled: "hold" } },
        });
        expect(problems).toEqual([
          `module "projects" job "${key}" must have a key that starts with "projects."`,
        ]);
      }
    });

    it("rejects a job without whenDisabled", () => {
      const problems = validateManifest(
        loose({ id: "projects", jobs: { "projects.sync": { run } } }),
      );
      expect(problems).toEqual([
        'module "projects" job "projects.sync" must declare whenDisabled as "expire", "resume" or "hold"',
      ]);
    });

    it("rejects an unknown policy", () => {
      expect(
        validateManifest(
          loose({
            id: "projects",
            jobs: { "projects.sync": { run, whenDisabled: "drop" } },
          }),
        ),
      ).toHaveLength(1);
    });

    it("requires expireAfter for expire", () => {
      for (const expireAfter of [undefined, "7", "0d", "1.5d", "7w", 7]) {
        expect(
          validateManifest(
            loose({
              id: "projects",
              jobs: {
                "projects.remind": { run, whenDisabled: "expire", expireAfter },
              },
            }),
          ),
        ).toHaveLength(1);
      }
    });

    it("rejects expireAfter on resume and hold", () => {
      for (const whenDisabled of ["resume", "hold"]) {
        expect(
          validateManifest(
            loose({
              id: "projects",
              jobs: {
                "projects.sync": { run, whenDisabled, expireAfter: "1d" },
              },
            }),
          ),
        ).toHaveLength(1);
      }
    });

    it("requires a run function", () => {
      expect(
        validateManifest(
          loose({
            id: "projects",
            jobs: { "projects.sync": { whenDisabled: "hold" } },
          }),
        ),
      ).toHaveLength(1);
    });
  });

  describe("notifications", () => {
    const kind = {
      line: { en: "{{actor}} did it", ar: "فعلها {{actor}}" },
      to: () => "/projects/tasks",
    };

    it("accepts types with a default and a scope", () => {
      expect(
        validateManifest({
          id: "projects",
          notifications: {
            task_assigned: { default: "on", scope: "workspace", kind },
            task_changed: { default: "off", scope: "workspace", kind },
            due2: { default: "on", scope: "organization", kind },
          },
        }),
      ).toEqual([]);
    });

    for (const key of [
      "TaskAssigned",
      "task-assigned",
      "projects.task_assigned",
      "_task",
      "task_",
      "task__assigned",
      "1task",
      "",
      "a".repeat(64),
    ]) {
      it(`rejects the type key ${JSON.stringify(key)}`, () => {
        const problems = validateManifest({
          id: "projects",
          notifications: { [key]: { default: "on", scope: "workspace", kind } },
        });
        expect(problems).toHaveLength(1);
        expect(problems[0]).toContain("notification type");
      });
    }

    it("requires default to be on or off", () => {
      for (const value of [undefined, "yes", true]) {
        const problems = validateManifest(
          loose({
            id: "projects",
            notifications: {
              task_assigned: { default: value, scope: "organization", kind },
            },
          }),
        );
        expect(problems).toEqual([
          'module "projects" notification type "task_assigned" must declare default as "on" or "off"',
        ]);
      }
    });

    it("requires scope to be organization or workspace", () => {
      for (const value of [undefined, "team", "Workspace", true]) {
        const problems = validateManifest(
          loose({
            id: "projects",
            notifications: {
              task_assigned: { default: "on", scope: value, kind },
            },
          }),
        );
        expect(problems).toEqual([
          'module "projects" notification type "task_assigned" must declare scope as "organization" or "workspace"',
        ]);
      }
    });

    it("requires a line in both languages and a link", () => {
      const to = kind.to;
      for (const [value, problems] of [
        [undefined, ["has no line and no link"]],
        [{ ...kind, line: { en: "Done" } }, ['has no line in "ar"']],
        [{ ...kind, line: { en: " ", ar: "تم" } }, ['has no line in "en"']],
        // Forms, with none for when no other fits.
        [
          { to, line: { en: { one: "One" }, ar: { other: "واحد" } } },
          ['has no line in "en"'],
        ],
        // A place written another way.
        [
          { to, line: { en: "{{ actor }} did it", ar: { other: "{{a-b}}" } } },
          [
            'has a place that is not like {{name}} in "en"',
            'has a place that is not like {{name}} in "ar"',
          ],
        ],
        [{ line: kind.line }, ["has no link"]],
        [{ ...kind, form: "named" }, ["must give form as a function"]],
      ] as const) {
        expect(
          validateManifest(
            loose({
              id: "projects",
              notifications: {
                task_assigned: {
                  default: "on",
                  scope: "workspace",
                  kind: value,
                },
              },
            }),
          ),
        ).toEqual(
          problems.map(
            (problem) =>
              `module "projects" notification type "task_assigned" ${problem}`,
          ),
        );
      }
    });

    it("rejects unknown fields on a type", () => {
      const problems = validateManifest(
        loose({
          id: "projects",
          notifications: {
            task_assigned: {
              default: "on",
              scope: "workspace",
              kind,
              channel: "email",
            },
          },
        }),
      );
      expect(problems).toEqual([
        'module "projects" notification type "task_assigned" has unknown field "channel"',
      ]);
    });

    it("rejects notifications that are not an object of types", () => {
      for (const notifications of [[], "task_assigned", { task: null }]) {
        expect(
          validateManifest(loose({ id: "projects", notifications })),
        ).toHaveLength(1);
      }
    });
  });

  describe("migrations", () => {
    it("accepts a file: URL", () => {
      expect(
        validateManifest({
          id: "projects",
          migrations: new URL("file:///srv/projects/migrations/"),
        }),
      ).toEqual([]);
    });

    for (const migrations of ["./migrations", new URL("https://x.test/m/")]) {
      it(`rejects ${String(migrations)}`, () => {
        expect(validateManifest(loose({ id: "projects", migrations }))).toEqual(
          [
            'module "projects" must give migrations as a file: URL, such as new URL("./migrations/", import.meta.url)',
          ],
        );
      });
    }
  });
});
