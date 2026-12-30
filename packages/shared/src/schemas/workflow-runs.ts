// The workflow an item goes through, and doing its steps (module contract,
// section 14; #173).
import * as z from "zod";
import { noNul } from "../contracts/search.ts";
import { id } from "./common.ts";
import { defineRoutes } from "./routes.ts";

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
} as const;

/** The longest note or reason a step is finished with. */
export const WORKFLOW_NOTE_MAX = 2000;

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

const RUN_URL = "/api/items/:itemId/workflow";
const STEP_URL = `${RUN_URL}/steps/:stepId`;
const itemParams = z.strictObject({ itemId: id });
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
      response: { 200: z.object({ workflow: workflowRun.nullable() }) },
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
        outcome: z.string().min(1).max(63),
        /**
         * Why, kept in the item's history. An approval needs it for every
         * outcome but `approve`.
         */
        note: z
          .string()
          .trim()
          .max(WORKFLOW_NOTE_MAX)
          // What PostgreSQL's jsonb can hold.
          .refine((note) => noNul(note) && note.isWellFormed())
          .optional(),
      }),
      response,
    },
  },
});
