import {
  type StepSettingsSchema,
  stepSettingsProblems,
  workStepSettings,
} from "@mediaapp/shared";
import type { ModuleContext } from "../modules/manifest.ts";

/** A step of the system that an item is at, as its module is told of it. */
export interface SystemStep {
  readonly itemId: string;
  /** What `ctx.workflows.report` names. Another one each time it is reached. */
  readonly stepId: string;
  /** What was filled in for the step in the workflow the item is on. */
  readonly settings: Readonly<Record<string, unknown>>;
}

/**
 * Does a step of the system. It runs as a job does, with no user and no
 * transaction open, and reports the outcome with `ctx.workflows.report`,
 * itself or later from a job of the module. It may be called more than once
 * for the same `stepId`. If it keeps throwing, core reports `failed`.
 */
export type SystemStepHandler = (
  ctx: ModuleContext,
  step: SystemStep,
) => unknown;

interface StepTypeFields {
  /** Lower-case kebab, unique in the module, never changes. */
  readonly id: string;
  /**
   * The message with its name, such as `mam.steps.catalogue`: a key that
   * starts with `<module-id>.`, in the web package's messages in both
   * languages.
   */
  readonly name: string;
  /**
   * What is filled in for each step of this type in a workflow: a
   * `z.strictObject` of plain JSON values. Omit it when there is nothing to
   * fill in.
   */
  readonly settings?: StepSettingsSchema;
  /**
   * The outcomes it can report, lower-case snake, at least one. Every step
   * type can also report `failed`, which is not listed.
   */
  readonly outcomes: readonly string[];
  /** The module's page that lists the items waiting at it, under `/<module-id>`. */
  readonly page?: string;
}

/**
 * A step type a module offers to the workflow engine (module contract,
 * section 14). Its full name is `<module-id>/<id>`. `performedBy` says who
 * does the step; one of the system also has the handler that does it.
 */
export type WorkflowStepType = StepTypeFields &
  (
    | { readonly performedBy: "person"; readonly run?: undefined }
    | { readonly performedBy: "system"; readonly run: SystemStepHandler }
  );

/** The outcome every step type can report besides its own. */
export const FAILED_OUTCOME = "failed";

/**
 * Declares a step type, for `workflowSteps` in the server manifest. The
 * declaration is checked with the manifest that lists it.
 */
export function defineWorkflowStep<const S extends WorkflowStepType>(
  step: S,
): S {
  return step;
}

/** The step of core's own for work done outside the app. */
export const WORK_STEP = "core/work";

/**
 * Core's own step types (module contract, section 14): `core/create` is the
 * first step of every workflow, `core/work` is work done outside the app, which
 * a person reports as done, and `core/approve` the approval. The web app has
 * their names.
 */
export const CORE_WORKFLOW_STEPS: readonly WorkflowStepType[] = [
  defineWorkflowStep({
    id: "create",
    name: "app.workflow.step.create",
    performedBy: "person",
    outcomes: ["created"],
  }),
  defineWorkflowStep({
    id: "work",
    name: "app.workflow.step.work",
    performedBy: "person",
    settings: workStepSettings,
    outcomes: ["done"],
  }),
  defineWorkflowStep({
    id: "approve",
    name: "app.workflow.step.approve",
    performedBy: "person",
    outcomes: ["approve", "approve_with_changes", "return", "reject"],
  }),
];

const STEP_ID = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
const STEP_ID_MAX = 63;
const OUTCOME = /^[a-z][a-z0-9]*(?:_[a-z0-9]+)*$/;
const OUTCOME_MAX = 63;
const FIELDS: readonly string[] = [
  "id",
  "name",
  "performedBy",
  "run",
  "settings",
  "outcomes",
  "page",
];

/** What is wrong with a step type's `outcomes`. */
function outcomeProblems(where: string, outcomes: unknown): string[] {
  if (!Array.isArray(outcomes) || outcomes.length === 0) {
    return [`${where} must list at least one outcome`];
  }
  const problems: string[] = [];
  for (const outcome of outcomes as unknown[]) {
    if (outcome === FAILED_OUTCOME) {
      problems.push(
        `${where} lists the outcome "${FAILED_OUTCOME}", which every step type has already`,
      );
    } else if (
      typeof outcome !== "string" ||
      !OUTCOME.test(outcome) ||
      outcome.length > OUTCOME_MAX
    ) {
      problems.push(
        `${where} has outcome ${JSON.stringify(outcome)}, which must be lower-case snake, such as done, at most ${OUTCOME_MAX} characters`,
      );
    }
  }
  if (new Set(outcomes).size !== outcomes.length) {
    problems.push(`${where} lists an outcome more than once`);
  }
  return problems;
}

/**
 * What is wrong with the `workflowSteps` of the module `id`. Core checks its
 * own with this too, whose names are messages of the app.
 */
export function workflowStepProblems(
  at: string,
  id: string,
  steps: unknown,
  namePrefix = id,
): string[] {
  if (steps === undefined) return [];
  if (!Array.isArray(steps)) {
    return [`${at} must give workflowSteps as a list of step types`];
  }
  const problems: string[] = [];
  const seen = new Set<string>();
  for (const step of steps as unknown[]) {
    const declared = (step ?? {}) as Record<string, unknown>;
    const stepId = declared.id;
    if (
      typeof stepId !== "string" ||
      !STEP_ID.test(stepId) ||
      stepId.length > STEP_ID_MAX
    ) {
      problems.push(
        `${at} declares a workflow step with id ${JSON.stringify(stepId)}, which must be lower-case kebab, such as free, at most ${STEP_ID_MAX} characters`,
      );
      continue;
    }
    const where = `${at} workflow step "${id}/${stepId}"`;
    if (seen.has(stepId)) problems.push(`${where} is declared twice`);
    seen.add(stepId);

    const { name, performedBy, run, settings, outcomes, page } = declared;
    if (
      typeof name !== "string" ||
      !name.startsWith(`${namePrefix}.`) ||
      name.length === namePrefix.length + 1
    ) {
      problems.push(
        `${where} must give name as a message key that starts with "${namePrefix}."`,
      );
    }
    if (performedBy !== "person" && performedBy !== "system") {
      problems.push(
        `${where} must declare performedBy as "person" or "system"`,
      );
    } else if (performedBy === "system" && typeof run !== "function") {
      problems.push(
        `${where} is performed by the system and has no run function`,
      );
    } else if (performedBy === "person" && run !== undefined) {
      problems.push(
        `${where} has a run function, which only a step performed by the system has`,
      );
    }
    problems.push(...outcomeProblems(where, outcomes));
    if (settings !== undefined) {
      for (const problem of stepSettingsProblems(settings)) {
        problems.push(`${where}: ${problem}`);
      }
    }
    if (
      page !== undefined &&
      (typeof page !== "string" ||
        (page !== `/${id}` && !page.startsWith(`/${id}/`)))
    ) {
      problems.push(`${where} must give page as a path under "/${id}"`);
    }
    for (const field of Object.keys(declared)) {
      if (!FIELDS.includes(field)) {
        problems.push(`${where} has unknown field "${field}"`);
      }
    }
  }
  return problems;
}
