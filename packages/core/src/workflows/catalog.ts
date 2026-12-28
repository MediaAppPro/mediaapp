import { CORE_ID } from "../modules/core-permissions.ts";
import { isModuleEnabled } from "../modules/enabled.ts";
import type { ModuleRegistry } from "../modules/registry.ts";
import type { MembershipServices } from "../organizations/organizations.ts";
import {
  CORE_WORKFLOW_STEPS,
  FAILED_OUTCOME,
  type WorkflowStepType,
} from "./steps.ts";

/** A step type a workflow of the organization can use. */
export interface AvailableWorkflowStep {
  /** `<module-id>/<step>`, or `core/<step>`: what a definition stores. */
  readonly type: string;
  /** The module that declares it, or `core`. */
  readonly moduleId: string;
  readonly step: WorkflowStepType;
  /** Every outcome it can report: its own, then `failed`. */
  readonly outcomes: readonly string[];
}

/**
 * The step types the organization can build a workflow from: core's own, then
 * those of its enabled modules in installation order (module contract,
 * section 14).
 */
export async function availableWorkflowSteps(
  services: MembershipServices,
  registry: ModuleRegistry,
  orgId: string,
): Promise<AvailableWorkflowStep[]> {
  const offered = registry.modules.filter(
    ({ workflowSteps }) => workflowSteps && workflowSteps.length > 0,
  );
  const enabled = await Promise.all(
    offered.map(({ id }) => isModuleEnabled(services, orgId, id)),
  );
  return [
    { id: CORE_ID, workflowSteps: CORE_WORKFLOW_STEPS },
    ...offered.filter((_, index) => enabled[index]),
  ].flatMap(({ id, workflowSteps = [] }) =>
    workflowSteps.map((step) => ({
      type: `${id}/${step.id}`,
      moduleId: id,
      step,
      outcomes: [...step.outcomes, FAILED_OUTCOME],
    })),
  );
}
