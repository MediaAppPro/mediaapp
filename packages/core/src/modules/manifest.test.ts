import {
  type ModuleManifest,
  ModuleDefinitionError,
  defineModule,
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
      permissions: [
        { key: "projects.task.create", defaultRoles: ["admin", "manager"] },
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
      migrations: "./migrations",
    } satisfies ModuleManifest;

    expect(defineModule(manifest)).toBe(manifest);
  });

  it("throws ModuleDefinitionError listing every problem", () => {
    const define = () =>
      defineModule({
        id: "projects",
        permissions: [{ key: "tasks.create", defaultRoles: [] }],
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
      "pg-stats",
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
        { key: "projects.task.read", defaultRoles: ["member"] },
        { key: "projectsx.task.read", defaultRoles: [] },
        { key: "review.item.read", defaultRoles: [] },
      ],
    });
    expect(problems).toHaveLength(2);
  });

  it("rejects a permission declared twice", () => {
    const permission = { key: "projects.task.read", defaultRoles: [] };
    expect(
      validateManifest({
        id: "projects",
        permissions: [permission, permission],
      }),
    ).toHaveLength(1);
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

  it("requires event names of three kebab parts", () => {
    const problems = validateManifest({
      id: "projects",
      events: {
        emits: ["work-items.task.created", "task.created", "a.b.c.d"],
        subscribes: { "Assets.asset.deleted": run },
      },
    });
    expect(problems).toHaveLength(3);
  });

  describe("jobs", () => {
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
});
