// Workflow definitions: what an owner or admin saves for an item type, or
// for one type in one programme, and the routes for it (module contract,
// section 14; #173).
import * as z from "zod";
import { noNul } from "../contracts/search.ts";
import type { ValidationIssue } from "../errors.ts";
import { id, timestamp } from "./common.ts";
import { defineRoutes } from "./routes.ts";
import { stepSettingField } from "./workflow-steps.ts";
import { workspaceParams } from "./workspace-routes.ts";

/** Organization-scoped; owners and admins hold it. */
export const WORKFLOW_PERMISSIONS = {
  /** Read, save and turn on or off workflow definitions. */
  manage: "workflows.manage",
} as const;

/** The most steps a definition has. */
export const WORKFLOW_STEPS_MAX = 50;
/** The longest name a step can have of its own. */
export const WORKFLOW_STEP_NAME_MAX = 100;
/** The most programmes a step names another person for. */
export const WORKFLOW_EXCEPTIONS_MAX = 200;

/** The error codes of workflow definitions. */
export const WORKFLOW_ERRORS = {
  /** No such definition in the organization. */
  notFound: "error.workflow.not_found",
  /** The type, or the type in that programme, has a definition already. */
  exists: "error.workflow.exists",
  /** Something is missing or wrong; `{ problems }`, a `WorkflowProblem` each. */
  incomplete: "error.workflow.incomplete",
  /** Optional or required needs the type's own definition, turned on. */
  typeOff: "error.workflow.type_off",
  /**
   * The "create" step does not let this person create an item of the type;
   * `{ typeId }`, and the item's `index` in a batch.
   */
  createNotAllowed: "error.workflow.create_not_allowed",
  /**
   * With this type or programme a workflow would become required, and the
   * item has none: only a new item starts one; `{ typeId }`.
   */
  newItemRequired: "error.workflow.new_item_required",
} as const;

/** What can be missing or wrong in a definition. */
export type WorkflowProblemCode =
  /** The first step is not `core/create`. */
  | "create_missing"
  /** A later step is `core/create`. */
  | "create_not_first"
  /** No such step type, or its module is not turned on. */
  | "type_unavailable"
  /** The settings do not pass the step type's schema; see `issues`. */
  | "settings_invalid"
  /** A person does the step, and nothing says how they are chosen. */
  | "performer_missing"
  /** The step cannot have a person chosen, or not in this way. */
  | "performer_not_allowed"
  | "team_missing"
  | "team_not_found"
  | "team_archived"
  | "person_missing"
  /** The person is not a member of the organization. */
  | "person_not_member"
  /** An exception names a programme that does not exist. */
  | "programme_not_found"
  /** Two exceptions name the same programme. */
  | "programme_repeated"
  /** An approval does not say which step it returns to. */
  | "return_missing"
  /** Only an approval returns. */
  | "return_not_allowed"
  /** The return points to the approval itself or a later step. */
  | "return_not_earlier";

/** One entry of `problems` in `error.workflow.incomplete`. */
export type WorkflowProblem = {
  /** The step's place in the definition, from 1. */
  step: number;
  code: WorkflowProblemCode;
  /** The programme, when the problem is in the exception for it. */
  programmeId?: string;
  /** What is wrong with the settings, `field` counted from them. */
  issues?: ValidationIssue[];
};

/** Whether PostgreSQL's jsonb can hold every string and key in `value`. */
function fitsJsonb(value: unknown): boolean {
  // A list, not recursion: a request may nest deeper than the call stack.
  const rest: unknown[] = [value];
  while (rest.length > 0) {
    const next = rest.pop();
    if (typeof next === "string") {
      if (!noNul(next) || !next.isWellFormed()) return false;
    } else if (typeof next === "object" && next !== null) {
      for (const entry of Object.entries(next)) rest.push(...entry);
    }
  }
  return true;
}

/** `null` and an absent value both say that the part is not filled in yet. */
const part = id.nullish();

/**
 * How the person who does a step is chosen. A part not filled in yet is
 * accepted here and refused by `error.workflow.incomplete`, which names it.
 */
export const workflowPerformerInput = z.discriminatedUnion("kind", [
  /** Any member of the team claims it. */
  z.strictObject({ kind: z.literal("team"), teamId: part }),
  /** Anyone who can open the item claims it. */
  z.strictObject({ kind: z.literal("anyone") }),
  /** A manager chooses, from the team. */
  z.strictObject({ kind: z.literal("assigned"), teamId: part }),
  /** Always this person, or another one in the programmes listed. */
  z.strictObject({
    kind: z.literal("person"),
    userId: part,
    exceptions: z
      .array(z.strictObject({ programmeId: id, userId: part }))
      .max(WORKFLOW_EXCEPTIONS_MAX)
      .default([]),
  }),
]);
export type WorkflowPerformerInput = z.output<typeof workflowPerformerInput>;

/** One line of text. Left empty, the step has no name of its own. */
const stepName = z
  .string()
  .trim()
  .max(WORKFLOW_STEP_NAME_MAX)
  .refine((text) => !/[\p{Cc}\u2028\u2029]/u.test(text) && text.isWellFormed());

export const workflowStepInput = z.strictObject({
  /** What tells it apart from others of its type; without one, its type's. */
  name: stepName.nullish(),
  /** The full name of its step type, such as `core/approve`. */
  type: z
    .string()
    .max(127)
    .regex(/^[a-z][a-z0-9-]*\/[a-z][a-z0-9-]*$/),
  settings: z
    .record(z.string().max(100), z.unknown())
    .refine(fitsJsonb)
    .default({}),
  /** Left out for a step the system does. */
  performer: workflowPerformerInput.nullish(),
  /** For an approval: the place, from 1, of the step it returns to. */
  returnTo: z.number().int().min(1).max(WORKFLOW_STEPS_MAX).nullish(),
});
export type WorkflowStepInput = z.output<typeof workflowStepInput>;

const steps = z.array(workflowStepInput).max(WORKFLOW_STEPS_MAX);

/** A definition as the list shows it. */
export const workflowSummary = z.object({
  id,
  typeId: id,
  /** Null for the type's own definition. */
  programmeId: id.nullable(),
  /** The version new items start with: the last one saved. */
  version: z.number().int().positive(),
  /** Whether it is turned on. */
  active: z.boolean(),
  createdAt: timestamp,
  updatedAt: timestamp,
});
export type WorkflowSummary = z.infer<typeof workflowSummary>;

const workflowPerformer = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("team"), teamId: id }),
  z.object({ kind: z.literal("anyone") }),
  z.object({ kind: z.literal("assigned"), teamId: id }),
  z.object({
    kind: z.literal("person"),
    userId: id,
    exceptions: z.array(z.object({ programmeId: id, userId: id })),
  }),
]);

/** A saved step. It has the shape a save takes. */
export const workflowStep = z.object({
  /** Its own name; null when it goes by its type's. */
  name: z.string().nullable(),
  type: z.string(),
  settings: z.record(z.string(), z.unknown()),
  performer: workflowPerformer.nullable(),
  returnTo: z.number().int().positive().nullable(),
});
export type WorkflowStep = z.infer<typeof workflowStep>;

/** A definition with the steps of its current version, in order. */
export const workflow = workflowSummary.extend({
  steps: z.array(workflowStep),
});
export type Workflow = z.infer<typeof workflow>;

/** A step type the organization can use, as the page that adds steps needs it. */
export const workflowStepType = z.object({
  /** The full name, such as `core/approve`: what a step stores. */
  type: z.string(),
  /** The module that declares it, or `core`. */
  moduleId: z.string(),
  /** The key of its name, in the module's messages. */
  name: z.string(),
  performedBy: z.enum(["person", "system"]),
  settings: z.array(stepSettingField),
});
export type WorkflowStepTypeInfo = z.infer<typeof workflowStepType>;

const params = z.strictObject({ workflowId: id });

/** Every route needs `workflows.manage`. */
export const workflowRoutes = defineRoutes({
  /** Every definition, oldest first. */
  listWorkflows: {
    method: "GET",
    url: "/api/workflows",
    schema: {
      response: { 200: z.object({ workflows: z.array(workflowSummary) }) },
    },
  },

  /** The step types a definition can use now: core's, then the modules'. */
  listWorkflowStepTypes: {
    method: "GET",
    url: "/api/workflows/step-types",
    schema: {
      response: { 200: z.object({ stepTypes: z.array(workflowStepType) }) },
    },
  },

  /** The first version of a definition. It is off until it is turned on. */
  createWorkflow: {
    method: "POST",
    url: "/api/workflows",
    schema: {
      body: z.strictObject({
        typeId: id,
        /** Left out for the type's own definition. */
        programmeId: id.nullish(),
        steps,
      }),
      response: { 201: workflow },
    },
  },

  getWorkflow: {
    method: "GET",
    url: "/api/workflows/:workflowId",
    schema: { params, response: { 200: workflow } },
  },

  /** Saves a new version. While the definition is on, new items use it. */
  saveWorkflow: {
    method: "PUT",
    url: "/api/workflows/:workflowId",
    schema: {
      params,
      body: z.strictObject({ steps }),
      response: { 200: workflow },
    },
  },

  /** Turns a definition on, after checking it again, or off. */
  setWorkflowActive: {
    method: "PUT",
    url: "/api/workflows/:workflowId/active",
    schema: {
      params,
      body: z.strictObject({ active: z.boolean() }),
      response: { 200: workflow },
    },
  },
});

/** How an item type uses its workflow in a workspace. */
export const WORKFLOW_MODES = [
  /** No workflow; the default. */
  "free",
  /** The person who creates the item chooses. */
  "optional",
  "required",
] as const;
export const workflowMode = z.enum(WORKFLOW_MODES);
export type WorkflowMode = z.infer<typeof workflowMode>;

/** The setting of one item type in one workspace. */
export const workflowTypeSetting = z.object({
  typeId: id,
  mode: workflowMode,
  /**
   * Whether the type's own definition is on. While it is not, the type is
   * free whatever `mode` says, and `mode` can only be set to free.
   */
  available: z.boolean(),
});
export type WorkflowTypeSetting = z.infer<typeof workflowTypeSetting>;

const SETTINGS_URL =
  "/api/organizations/current/workspaces/:number/workflow-settings";

/**
 * For owners, admins and those who hold `workspace.members.manage` in the
 * workspace.
 */
export const workflowSettingRoutes = defineRoutes({
  /** Every item type, archived ones too, in their order. */
  listWorkflowSettings: {
    method: "GET",
    url: SETTINGS_URL,
    schema: {
      params: workspaceParams,
      response: { 200: z.object({ settings: z.array(workflowTypeSetting) }) },
    },
  },

  setWorkflowSetting: {
    method: "PUT",
    url: `${SETTINGS_URL}/:typeId`,
    schema: {
      params: workspaceParams.extend({ typeId: id }),
      body: z.strictObject({ mode: workflowMode }),
      response: { 200: workflowTypeSetting },
    },
  },
});
