// The events of a workflow (module contract, section 14; #173), written to the
// outbox in the transaction of the move they tell of.
import { randomUUID } from "node:crypto";
import {
  WORKFLOW_EVENTS,
  type WorkflowRunEndedEventPayload,
  type WorkflowStepEventPayload,
  type WorkflowStepFinishedEventPayload,
} from "@mediaapp/shared";
import type { Transaction } from "../db/client.ts";
import { writeEvents } from "../modules/outbox.ts";

/** One event, and the home workspace of its item, where handlers run. */
export type WorkflowEvent = { homeId: string } & (
  | {
      name: typeof WORKFLOW_EVENTS.stepReached;
      payload: WorkflowStepEventPayload;
    }
  | {
      name: typeof WORKFLOW_EVENTS.stepFinished;
      payload: WorkflowStepFinishedEventPayload;
    }
  | {
      name: typeof WORKFLOW_EVENTS.runEnded;
      payload: WorkflowRunEndedEventPayload;
    }
);

/**
 * Writes `events` to the outbox in `tx`, in their order. `actorId` is who made
 * the move; null when no person did.
 */
export async function emitWorkflowEvents(
  tx: Transaction,
  orgId: string,
  actorId: string | null,
  events: readonly WorkflowEvent[],
): Promise<void> {
  const occurredAt = new Date().toISOString();
  await writeEvents(
    tx,
    events.map(({ name, homeId, payload }) => ({
      id: randomUUID(),
      name,
      version: 1,
      orgId,
      occurredAt,
      actor: actorId ? { type: "user", id: actorId } : { type: "system" },
      workspaceId: homeId,
      payload,
    })),
  );
}
