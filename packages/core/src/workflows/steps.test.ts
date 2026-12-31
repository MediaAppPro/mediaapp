import {
  type ModuleManifest,
  ModuleDefinitionError,
  defineModule,
  validateManifest,
} from "../modules/manifest.ts";
import {
  CORE_WORKFLOW_STEPS,
  defineWorkflowStep,
  workflowStepProblems,
} from "./steps.ts";

const free = defineWorkflowStep({
  id: "free",
  name: "projects.steps.free",
  performedBy: "person",
  outcomes: ["done"],
  page: "/projects/steps",
});

/** The problems of a manifest that offers `steps`, as plain JS could write. */
const problems = (steps: unknown) =>
  validateManifest({
    id: "projects",
    workflowSteps: steps,
  } as unknown as ModuleManifest);
/** The problems of `free` with some fields changed. */
const changed = (fields: Record<string, unknown>) =>
  problems([{ ...free, ...fields }]);
const at = 'module "projects" workflow step "projects/free"';

describe("workflowSteps", () => {
  it("accepts valid step types, with or without a page", () => {
    const encode = defineWorkflowStep({
      id: "copy-files",
      name: "projects.steps.copy",
      performedBy: "system",
      run: () => undefined,
      outcomes: ["done", "nothing_to_do"],
    });
    expect(problems([free, encode])).toEqual([]);
    expect(changed({ page: "/projects" })).toEqual([]);
    expect(problems([])).toEqual([]);
  });

  it("stops a module with a malformed step type when it is defined", () => {
    const define = () =>
      defineModule({
        id: "projects",
        workflowSteps: [{ ...free, outcomes: [] }],
      });
    expect(define).toThrow(ModuleDefinitionError);
    expect(define).toThrow(`${at} must list at least one outcome`);
  });

  it("refuses a value that is not a list", () => {
    expect(problems({ free })).toEqual([
      'module "projects" must give workflowSteps as a list of step types',
    ]);
  });

  for (const id of [undefined, "", "Free", "free_step", "a".repeat(64)]) {
    it(`refuses the id ${JSON.stringify(id)}`, () => {
      expect(changed({ id })).toEqual([
        expect.stringContaining("which must be lower-case kebab"),
      ]);
    });
  }

  it("refuses an entry that is no object", () => {
    for (const entry of [null, "free", 1]) {
      expect(problems([entry])).toEqual([
        expect.stringContaining("workflow step with id undefined"),
      ]);
    }
  });

  it("refuses an id declared twice", () => {
    expect(problems([free, free])).toEqual([`${at} is declared twice`]);
  });

  it("requires a name under the module's own keys", () => {
    for (const name of [
      undefined,
      "Free step",
      "app.steps.free",
      "projects.",
    ]) {
      expect(changed({ name })).toEqual([
        `${at} must give name as a message key that starts with "projects."`,
      ]);
    }
  });

  it("requires performedBy to be person or system", () => {
    for (const performedBy of [undefined, "team"]) {
      expect(changed({ performedBy })).toEqual([
        `${at} must declare performedBy as "person" or "system"`,
      ]);
    }
  });

  it("requires a run function of the system's steps, and of no other", () => {
    for (const run of [undefined, "copy"]) {
      expect(changed({ performedBy: "system", run })).toEqual([
        `${at} is performed by the system and has no run function`,
      ]);
    }
    expect(changed({ run: () => undefined })).toEqual([
      `${at} has a run function, which only a step performed by the system has`,
    ]);
  });

  it("requires outcomes, each once and in lower-case snake", () => {
    for (const outcomes of [undefined, [], "done"]) {
      expect(changed({ outcomes })).toEqual([
        `${at} must list at least one outcome`,
      ]);
    }
    for (const outcome of ["Done", "all-done", "", 1]) {
      expect(changed({ outcomes: [outcome] })).toEqual([
        expect.stringContaining("which must be lower-case snake"),
      ]);
    }
    expect(changed({ outcomes: ["done", "done"] })).toEqual([
      `${at} lists an outcome more than once`,
    ]);
  });

  it("refuses failed as an outcome of its own", () => {
    expect(changed({ outcomes: ["done", "failed"] })).toEqual([
      `${at} lists the outcome "failed", which every step type has already`,
    ]);
  });

  it("names the step in what is wrong with its settings", () => {
    expect(changed({ settings: {} })).toEqual([
      `${at}: settings must be a Zod object`,
    ]);
  });

  it("requires a page under the module's own path", () => {
    for (const page of ["/review", "/projects-old", "projects", 1]) {
      expect(changed({ page })).toEqual([
        `${at} must give page as a path under "/projects"`,
      ]);
    }
  });

  it("refuses unknown fields", () => {
    expect(changed({ icon: "film" })).toEqual([
      `${at} has unknown field "icon"`,
    ]);
  });
});

describe("core's own step types", () => {
  it("follow the same rules, with names of the app", () => {
    expect(
      workflowStepProblems("core", "core", CORE_WORKFLOW_STEPS, "app"),
    ).toEqual([]);
  });
});
