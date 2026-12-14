import type { ModuleManifest } from "./manifest.ts";
import { ModuleStartupError, createModuleRegistry } from "./registry.ts";

const factory = () => ({});

function startupProblems(run: () => unknown): readonly string[] {
  try {
    run();
  } catch (error) {
    if (error instanceof ModuleStartupError) return error.problems;
    throw error;
  }
  throw new Error("expected startup to fail");
}

describe("createModuleRegistry", () => {
  it("starts with no modules and core's defaults for its required capabilities", () => {
    const registry = createModuleRegistry([]);
    expect(registry.modules).toEqual([]);
    expect(registry.provider("work-items")).toBeUndefined();
    expect(registry.provider("search")?.kind).toBe("core");
  });

  it("lets an installed module replace core's search provider", () => {
    const registry = createModuleRegistry([
      { id: "opensearch", provides: { search: factory } },
    ]);
    expect(registry.provider("search")).toEqual({
      kind: "module",
      moduleId: "opensearch",
      create: factory,
    });
  });

  it("registers installed modules and their capabilities", () => {
    const projects: ModuleManifest = {
      id: "projects",
      provides: { "work-items": factory },
    };
    const registry = createModuleRegistry([projects]);

    expect(registry.module("projects")).toBe(projects);
    expect(registry.module("review")).toBeUndefined();
    expect(registry.provider("work-items")).toEqual({
      kind: "module",
      moduleId: "projects",
      create: factory,
    });
  });

  it("refuses to start when two modules provide the same capability, naming both", () => {
    const problems = startupProblems(() =>
      createModuleRegistry([
        { id: "projects", provides: { "work-items": factory } },
        { id: "tickets", provides: { "work-items": factory } },
      ]),
    );
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain('"work-items"');
    expect(problems[0]).toContain('"projects"');
    expect(problems[0]).toContain('"tickets"');
  });

  it("provides items itself, and refuses a module that provides them", () => {
    expect(createModuleRegistry([]).provider("items")?.kind).toBe("core");
    const problems = startupProblems(() =>
      createModuleRegistry([{ id: "catalogue", provides: { items: factory } }]),
    );
    expect(problems).toEqual([
      'module "catalogue" provides "items", which core provides itself',
    ]);
  });

  it("lets a module subscribe to item events without listing items under uses", () => {
    expect(() =>
      createModuleRegistry([
        {
          id: "projects",
          events: { subscribes: { "items.item.deleted": factory } },
        },
      ]),
    ).not.toThrow();
  });

  it("keeps the id items for core", () => {
    const problems = startupProblems(() =>
      createModuleRegistry([{ id: "items" }]),
    );
    expect(problems[0]).toContain('module id "items"');
  });

  it("refuses to start when a module id is installed twice", () => {
    expect(
      startupProblems(() =>
        createModuleRegistry([{ id: "projects" }, { id: "projects" }]),
      ),
    ).toEqual(['module id "projects" is installed twice']);
  });

  it("refuses to start when an installed manifest is invalid", () => {
    const withoutPolicy = {
      id: "projects",
      jobs: { "projects.sync": { run: factory } },
    } as unknown as ModuleManifest;
    const problems = startupProblems(() =>
      createModuleRegistry([withoutPolicy]),
    );
    expect(problems[0]).toContain("whenDisabled");
  });

  describe("required capabilities", () => {
    it("uses the core default when no module provides it", () => {
      const registry = createModuleRegistry([], {
        required: [{ name: "storage", coreDefault: factory }],
      });
      expect(registry.provider("storage")).toEqual({
        kind: "core",
        create: factory,
      });
    });

    it("prefers an installed module over the core default", () => {
      const moduleFactory = () => ({ module: true });
      const registry = createModuleRegistry(
        [{ id: "s3-storage", provides: { storage: moduleFactory } }],
        { required: [{ name: "storage", coreDefault: factory }] },
      );
      expect(registry.provider("storage")).toEqual({
        kind: "module",
        moduleId: "s3-storage",
        create: moduleFactory,
      });
    });

    it("accepts a module provider when core has no default", () => {
      const registry = createModuleRegistry(
        [{ id: "s3-storage", provides: { storage: factory } }],
        { required: [{ name: "storage" }] },
      );
      expect(registry.provider("storage")?.kind).toBe("module");
    });

    it("refuses to start when there is neither a module provider nor a core default", () => {
      const problems = startupProblems(() =>
        createModuleRegistry([], { required: [{ name: "storage" }] }),
      );
      expect(problems).toHaveLength(1);
      expect(problems[0]).toContain('"storage"');
    });

    it("rejects a required capability declared twice", () => {
      expect(
        startupProblems(() =>
          createModuleRegistry([], {
            required: [
              { name: "storage", coreDefault: factory },
              { name: "storage", coreDefault: factory },
            ],
          }),
        ),
      ).toHaveLength(1);
    });
  });

  describe("events", () => {
    it("refuses to start when two modules emit the same event, naming both", () => {
      // Each manifest is valid on its own; only together do they clash.
      const problems = startupProblems(() =>
        createModuleRegistry([
          {
            id: "projects",
            provides: { "work-items": factory },
            events: { emits: ["work-items.task.created"] },
          },
          {
            id: "tickets",
            provides: { "work-items": factory },
            events: { emits: ["work-items.task.created"] },
          },
        ]),
      );
      const clash = problems.find((p) =>
        p.startsWith('event "work-items.task.created"'),
      );
      expect(clash).toContain('"projects"');
      expect(clash).toContain('"tickets"');
    });

    it("refuses to start when a module emits an event of a capability it does not provide", () => {
      const problems = startupProblems(() =>
        createModuleRegistry([
          { id: "projects", events: { emits: ["assets.asset.deleted"] } },
        ]),
      );
      expect(problems).toHaveLength(1);
      expect(problems[0]).toContain("assets.asset.deleted");
    });

    it("lets a module subscribe to the events of a core capability", () => {
      const projects: ModuleManifest = {
        id: "projects",
        events: { subscribes: { "members.member.removed": factory } },
      };
      expect(() =>
        createModuleRegistry([projects], { capabilities: ["members"] }),
      ).not.toThrow();
      const problems = startupProblems(() => createModuleRegistry([projects]));
      expect(problems).toHaveLength(1);
      expect(problems[0]).toContain('"members.member.removed"');
    });
  });

  it("accepts an optional capability that nothing provides", () => {
    const registry = createModuleRegistry([
      { id: "projects", uses: ["assets"] },
    ]);
    expect(registry.provider("assets")).toBeUndefined();
  });

  it("reports every problem at once", () => {
    const problems = startupProblems(() =>
      createModuleRegistry(
        [
          { id: "projects", provides: { "work-items": factory } },
          { id: "tickets", provides: { "work-items": factory } },
          { id: "Bad" },
        ],
        { required: [{ name: "storage" }] },
      ),
    );
    expect(problems).toHaveLength(3);
  });
});
