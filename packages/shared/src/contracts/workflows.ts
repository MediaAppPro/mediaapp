// What modules read of the workflow engine (module contract, section 14;
// #173): the events core emits as an item goes through its workflow, and the
// view of the steps that items are at. The engine is part of core and is not
// a capability; a module reports a step with `ctx.workflows.report`.
import * as z from "zod";
import { id } from "../schemas/common.ts";

/** What the names of the engine's events start with. */
export const WORKFLOW_EVENT_SOURCE = "workflows";

/**
 * The view of the steps that items are at now, as a module lists it under
 * `reads` and asks `ctx.reads` for it.
 */
export const WORKFLOW_STEPS_VIEW = "core.workflow_steps_view";

/** The events of the workflow of an item, through the outbox. */
export const WORKFLOW_EVENTS = {
  /**
   * The item reached a step, which waits now, or is somebody's at once. Again,
   * with another `stepId`, each time the item comes to the step.
   */
  stepReached: "workflows.step.reached",
  /**
   * A step was finished with an outcome; "create" too, with `created`. A step
   * that a manager skipped, moved the item back from or cancelled has none:
   * the event of the step the item is at then, or of the end, tells of it.
   */
  stepFinished: "workflows.step.finished",
  /** The workflow ended. A rejected one can go on: `stepReached` says so. */
  runEnded: "workflows.run.ended",
} as const;

/**
 * The payload of `workflows.step.reached`. Handlers accept unknown fields,
 * which a newer core may add.
 */
export const workflowStepEventPayload = z.object({
  itemId: id,
  /** The step as the item is at it, as `ctx.workflows.report` takes it. */
  stepId: id,
  /** The step type's full name, such as `core/approve`. */
  stepType: z.string(),
  /** The step's place in the workflow, from 1. */
  position: z.number().int().positive(),
});
export type WorkflowStepEventPayload = z.infer<typeof workflowStepEventPayload>;

/** The payload of `workflows.step.finished`. */
export const workflowStepFinishedEventPayload = workflowStepEventPayload.extend(
  { outcome: z.string() },
);
export type WorkflowStepFinishedEventPayload = z.infer<
  typeof workflowStepFinishedEventPayload
>;

/** The payload of `workflows.run.ended`, with how the workflow ended. */
export const workflowRunEndedEventPayload = z.object({
  itemId: id,
  state: z.enum(["done", "rejected", "cancelled"]),
});
export type WorkflowRunEndedEventPayload = z.infer<
  typeof workflowRunEndedEventPayload
>;
