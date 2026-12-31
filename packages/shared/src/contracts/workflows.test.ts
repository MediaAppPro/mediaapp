import {
  WORKFLOW_EVENTS,
  WORKFLOW_EVENT_SOURCE,
  workflowRunEndedEventPayload,
  workflowStepEventPayload,
  workflowStepFinishedEventPayload,
} from "../index.ts";

const uuid = "0193b3a0-7c2e-7000-8000-000000000001";

describe("the events of a workflow", () => {
  it("names every event under workflows", () => {
    for (const name of Object.values(WORKFLOW_EVENTS)) {
      expect(name).toMatch(/^workflows\.(step|run)\.[a-z]+$/);
      expect(name.startsWith(`${WORKFLOW_EVENT_SOURCE}.`)).toBe(true);
    }
  });

  it("accepts payloads from a newer core", () => {
    const step = {
      itemId: uuid,
      stepId: uuid,
      stepType: "core/approve",
      position: 2,
    };
    expect(workflowStepEventPayload.parse({ ...step, extra: 1 })).toEqual(step);
    expect(
      workflowStepFinishedEventPayload.parse({
        ...step,
        outcome: "approve",
        extra: 1,
      }),
    ).toEqual({ ...step, outcome: "approve" });
    expect(
      workflowRunEndedEventPayload.parse({
        itemId: uuid,
        state: "done",
        extra: 1,
      }),
    ).toEqual({ itemId: uuid, state: "done" });
  });
});
