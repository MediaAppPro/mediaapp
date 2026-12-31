// The workflow an item goes through, and doing its steps (module contract,
// section 14; #173).
import * as z from "zod";
import { noNul } from "../contracts/search.ts";
import { id, timestamp } from "./common.ts";
import { defineRoutes } from "./routes.ts";
import { WORKFLOW_STEPS_MAX } from "./workflows.ts";

/** Why a step is not taken, given back, assigned or finished. */
export const WORKFLOW_STEP_ERRORS = {
  /** The item has no such step. */
  notFound: "error.workflow.step_not_found",
  /** The workflow has ended. */
  notRunning: "error.workflow.not_running",
  /** The step is finished, and the item is at another one. */
  finished: "error.workflow.step_finished",
  /** The step is not one this person may take. */
  claimNotAllowed: "error.workflow.claim_not_allowed",
  /** Somebody has the step already. */
  taken: "error.workflow.step_taken",
  /** This person does not hold the step, or can no longer do it. */
  notHolder: "error.workflow.not_holder",
  /** This person does not manage the item's home workspace. */
  notManager: "error.workflow.not_manager",
  /** Nobody is chosen for this step by a manager. */
  assignNotAllowed: "error.workflow.assign_not_allowed",
  /** The person named is not in the step's team, or the team is archived. */
  notInTeam: "error.workflow.not_in_team",
  /** The step type does not have this outcome; `{ outcome }`. */
  outcomeUnknown: "error.workflow.outcome_unknown",
  /** This outcome needs a note that says why; `{ outcome }`. */
  noteRequired: "error.workflow.note_required",
  /** The system does the step, so no person can be given it. */
  noPerson: "error.workflow.no_person",
  /** The person named cannot open the item. */
  cannotOpen: "error.workflow.cannot_open",
  /** The workflow has no such step, or not an earlier one. */
  moveNotAllowed: "error.workflow.move_not_allowed",
  /** The workflow is not rejected at this step, or not any more. */
  notRejected: "error.workflow.not_rejected",
  /** The step has failed, and waits for a manager. */
  stepFailed: "error.workflow.step_failed",
  /** The step has not failed, so it cannot be run again. */
  notFailed: "error.workflow.step_not_failed",
  /** The module that reports on a step does not declare its type. */
  notDeclared: "error.workflow.step_not_declared",
} as const;

/** The longest note or reason a step is finished with. */
export const WORKFLOW_NOTE_MAX = 2000;

/**
 * What a manager of the item's home workspace may do outside the rules of the
 * workflow: give the step to anyone who can open the item, skip it, move the
 * item back, lift a rejection, and cancel the workflow.
 */
export const WORKFLOW_EXCEPTION_KINDS = [
  "give",
  "skip",
  "back",
  "lift",
  "cancel",
] as const;
export type WorkflowExceptionKind = (typeof WORKFLOW_EXCEPTION_KINDS)[number];

/** The step an item is at. */
export const workflowRunStep = z.object({
  /** Another one each time the item reaches a step, also the same step. */
  id,
  /** Its place in the workflow, from 1. */
  position: z.number().int().positive(),
  /** The full name of its step type, such as `core/approve`. */
  type: z.string(),
  /** Null while the step waits for somebody to take it or be given it. */
  holder: z
    .object({
      /** Null once the account is deleted. */
      userId: id.nullable(),
      /**
       * Whether they can still do it. Someone who left the step's team, or
       * the organization, cannot, nor anyone while the team is archived.
       */
      active: z.boolean(),
    })
    .nullable(),
});

/** The workflow of an item. */
export const workflowRun = z.object({
  id,
  state: z.enum(["running", "done", "rejected", "cancelled"]),
  /** Null once the workflow has ended. */
  step: workflowRunStep.nullable(),
});
export type WorkflowRun = z.infer<typeof workflowRun>;

/**
 * Why the step an item is at is not being done now. The first that holds is
 * given, in this order.
 */
export const WORKFLOW_WAITS = [
  /** The item is in the trash. */
  "trashed",
  /** It failed, and a manager has to run it again or go past it. */
  "failed",
  /** The module that has the step type is off, or no longer installed. */
  "module_off",
  /** Whoever holds it, or whose it always is, can no longer do it. */
  "person_gone",
  /** A manager has to choose someone. */
  "not_chosen",
  /** Nobody has taken it. */
  "not_taken",
] as const;
export type WorkflowWait = (typeof WORKFLOW_WAITS)[number];

/** One step of the version of the workflow an item is on. */
export const itemWorkflowStep = z.object({
  position: z.number().int().positive(),
  type: z.string(),
  /** The module that declares the type, or `core`. */
  moduleId: z.string(),
  /** The name the workflow gives the step; null when it goes by its type's. */
  ownName: z.string().nullable(),
  /** The message with its type's name; null while its module is off. */
  name: z.string().nullable(),
  /** The module's page for steps of this type; null for one without. */
  page: z.string().nullable(),
  /** Who does it, by name; null for a step the system does. */
  performer: z
    .object({
      kind: z.enum(["anyone", "team", "assigned", "person"]),
      team: z.object({ name: z.string(), archived: z.boolean() }).nullable(),
      /** The one whose step it always is, for the item's programme. */
      userId: id.nullable(),
      /** False once that person has left the organization. */
      active: z.boolean(),
    })
    .nullable(),
  /** For an approval: the position of the step it returns to. */
  returnTo: z.number().int().positive().nullable(),
  /**
   * Whether a manager let the item go past it, the last time it was there,
   * without the step being done.
   */
  skipped: z.boolean(),
});
export type ItemWorkflowStep = z.infer<typeof itemWorkflowStep>;

/** The step an item is at, as the person who asks finds it. */
export const itemWorkflowOpenStep = workflowRunStep.extend({
  /** Null while its holder does it, and for a step the system does. */
  waits: z.enum(WORKFLOW_WAITS).nullable(),
  /**
   * What the workflow says about how to do it, for the person who has it or
   * can take it. Null for anyone else, and when it says nothing.
   */
  instructions: z.string().nullable(),
  /**
   * For a step that failed: the reason its module gave, null when the module
   * gave none. Null for any other step.
   */
  failure: z.object({ note: z.string().nullable() }).nullable(),
  /** What this person may do with it now. */
  actions: z.object({
    claim: z.boolean(),
    release: z.boolean(),
    /** Whom they may name for it; null when they may not name anyone. */
    assign: z.array(id).nullable(),
    /** The outcomes they may finish it with. */
    finish: z.array(z.object({ outcome: z.string(), needsNote: z.boolean() })),
    /** Run a step that failed again. */
    again: z.boolean(),
  }),
});
export type ItemWorkflowOpenStep = z.infer<typeof itemWorkflowOpenStep>;

/** The workflow of an item as its page shows it. */
export const itemWorkflow = workflowRun.extend({
  /** The step it is at; the last one it was at once it has ended. */
  position: z.number().int().positive(),
  step: itemWorkflowOpenStep.nullable(),
  /** Every step, in order. */
  steps: z.array(itemWorkflowStep),
  /**
   * The exceptions this person may make now, and the step they name: the one
   * the item is at, or was rejected at. Null when they may make none.
   */
  exceptions: z
    .object({ stepId: id, kinds: z.array(z.enum(WORKFLOW_EXCEPTION_KINDS)) })
    .nullable(),
  /** How it ended; null while it runs. */
  end: z
    .object({
      at: timestamp,
      /** Who ended it; null for the system, and once the account is deleted. */
      userId: id.nullable(),
      /** Whether a step of the system ended it, and no person. */
      system: z.boolean(),
      note: z.string().nullable(),
    })
    .nullable(),
});
export type ItemWorkflow = z.infer<typeof itemWorkflow>;

/** One move of a workflow. */
export const workflowMove = z.object({
  id,
  at: timestamp,
  /** The step it is about. */
  position: z.number().int().positive(),
  /**
   * `passed` is an approval that let the item through by itself. `failed` is a
   * step its module could not do, and `run_again` a manager starting it once
   * more. Those after it are a manager's exceptions.
   */
  action: z.enum([
    "claimed",
    "released",
    "assigned",
    "finished",
    "passed",
    "failed",
    "run_again",
    "reassigned",
    "skipped",
    "moved_back",
    "lifted",
    "cancelled",
  ]),
  /**
   * Who made it; null when the workflow itself or the system did, and once
   * the account is deleted.
   */
  actorId: id.nullable(),
  /** For `finished` and `failed`: whether it is a step the system does. */
  system: z.boolean(),
  /** For `assigned` and `reassigned`: who was given the step. */
  userId: id.nullable(),
  /** For the same two: who had it before, if somebody did. */
  fromUserId: id.nullable(),
  /**
   * For `skipped`, `moved_back` and `lifted`: the position the item went to.
   * Null for a step that was skipped as the last one.
   */
  to: z.number().int().positive().nullable(),
  /** For `finished`: the outcome. */
  outcome: z.string().nullable(),
  /**
   * The note written with an outcome, or the reason for an exception or a
   * failure.
   */
  note: z.string().nullable(),
});
export type WorkflowMoveEntry = z.infer<typeof workflowMove>;

export const workflowMovePage = z.object({
  /** Newest first. */
  entries: z.array(workflowMove),
  /** Asks for the entries after these; null when there are no more. */
  nextCursor: id.nullable(),
});
export type WorkflowMovePage = z.infer<typeof workflowMovePage>;

const RUN_URL = "/api/items/:itemId/workflow";
const STEP_URL = `${RUN_URL}/steps/:stepId`;
const itemParams = z.strictObject({ itemId: id });
const note = z
  .string()
  .trim()
  .max(WORKFLOW_NOTE_MAX)
  // What PostgreSQL's jsonb can hold.
  .refine((text) => noNul(text) && text.isWellFormed());
const reason = note.min(1);
const position = z.number().int().min(1).max(WORKFLOW_STEPS_MAX);

/** An exception, and why it is made. */
export const workflowExceptionInput = z.discriminatedUnion("kind", [
  /** To anyone who can open the item, also outside the step's team. */
  z.strictObject({ kind: z.literal("give"), userId: id, reason }),
  /** The next step waits, or the workflow is done. */
  z.strictObject({ kind: z.literal("skip"), reason }),
  /** To an earlier step. */
  z.strictObject({ kind: z.literal("back"), to: position, reason }),
  /** A rejected workflow runs again, from any step. */
  z.strictObject({ kind: z.literal("lift"), to: position, reason }),
  /** The workflow ends, and the item is kept. */
  z.strictObject({ kind: z.literal("cancel"), reason }),
]);
export type WorkflowExceptionInput = z.infer<typeof workflowExceptionInput>;

/** The longest name of an outcome. */
const OUTCOME_MAX = 63;

/**
 * What a module tells core about a step of one of its own step types
 * (`ctx.workflows.report`; module contract, section 14).
 */
export const workflowReport = z.strictObject({
  itemId: id,
  /** The step, as the item is at it. */
  stepId: id,
  /** One the step type declares, or `failed`, which needs the note. */
  outcome: z.string().min(1).max(OUTCOME_MAX),
  note: note.optional(),
  /**
   * For a step a person performs, reported by an event handler or a job: who
   * does the step. A request reports for its own user.
   */
  userId: id.optional(),
});
export type WorkflowReport = z.input<typeof workflowReport>;

const stepParams = itemParams.extend({ stepId: id });
/** Each change answers with the workflow as it is after it. */
const response = { 200: workflowRun };

/**
 * For whoever can open the item. A change names the step it is about, so one
 * sent twice, or late, never reaches the step after it.
 */
export const workflowRunRoutes = defineRoutes({
  getItemWorkflow: {
    method: "GET",
    url: RUN_URL,
    schema: {
      params: itemParams,
      /** Null for an item without a workflow. */
      response: { 200: z.object({ workflow: itemWorkflow.nullable() }) },
    },
  },

  /** The moves of the item's workflow; none for an item without one. */
  listItemWorkflowHistory: {
    method: "GET",
    url: `${RUN_URL}/history`,
    schema: {
      params: itemParams,
      querystring: z.strictObject({ cursor: id.optional() }),
      response: { 200: workflowMovePage },
    },
  },

  /** Takes a step that waits. */
  claimWorkflowStep: {
    method: "POST",
    url: `${STEP_URL}/claim`,
    schema: { params: stepParams, response },
  },

  /** Gives back a step the caller holds; it waits again. */
  releaseWorkflowStep: {
    method: "POST",
    url: `${STEP_URL}/release`,
    schema: { params: stepParams, response },
  },

  /** Names who does a step, for a manager of the item's home workspace. */
  assignWorkflowStep: {
    method: "PUT",
    url: `${STEP_URL}/assignee`,
    schema: {
      params: stepParams,
      body: z.strictObject({ userId: id }),
      response,
    },
  },

  /**
   * Finishes a step the caller holds. The item goes to the next one, or where
   * the outcome of an approval sends it.
   */
  finishWorkflowStep: {
    method: "POST",
    url: `${STEP_URL}/finish`,
    schema: {
      params: stepParams,
      /** One of the outcomes the step type declares. */
      body: z.strictObject({
        outcome: z.string().min(1).max(OUTCOME_MAX),
        /**
         * Why, kept in the item's history. An approval needs it for every
         * outcome but `approve`.
         */
        note: note.optional(),
      }),
      response,
    },
  },

  /**
   * Starts a step that failed once more, for a manager of the item's home
   * workspace. It waits as if the item had just reached it.
   */
  runWorkflowStepAgain: {
    method: "POST",
    url: `${STEP_URL}/again`,
    schema: { params: stepParams, response },
  },

  /**
   * An exception of a manager of the item's home workspace, on the step the
   * item is at or was rejected at.
   */
  makeWorkflowException: {
    method: "POST",
    url: `${STEP_URL}/exception`,
    schema: { params: stepParams, body: workflowExceptionInput, response },
  },
});
