// How a person looks at a workflow definition (#173): as a list or on the
// canvas. The choice is kept for them on this device, for every definition.
// The list is what opens until they choose the canvas.
import { useState } from "react";
import { type Store, deviceStore, read, write } from "./preferences.ts";

export const WORKFLOW_VIEWS = ["list", "canvas"] as const;
export type WorkflowView = (typeof WORKFLOW_VIEWS)[number];

/** Where a user's choice is kept on this device. */
export const workflowViewKey = (userId: string) =>
  `mediaapp.workflow-view.${userId}`;

export function readWorkflowView(
  store: Store | undefined,
  userId: string,
): WorkflowView {
  const kept = read(store, workflowViewKey(userId));
  return WORKFLOW_VIEWS.find((view) => view === kept) ?? "list";
}

/** The view shown, and the way to choose the other. */
export function useWorkflowView(
  userId: string,
): [WorkflowView, (view: WorkflowView) => void] {
  const [view, setView] = useState(() =>
    readWorkflowView(deviceStore(), userId),
  );
  return [
    view,
    (next) => {
      write(deviceStore(), workflowViewKey(userId), next);
      setView(next);
    },
  ];
}
