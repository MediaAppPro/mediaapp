// The palette of a workflow definition (#173): the step types the
// organization can use, and nothing else. The list adds from it at the end,
// the canvas at any place.
import {
  WORKFLOW_STEPS_MAX,
  type WorkflowStepTypeInfo,
} from "@mediaapp/shared";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@mediaapp/ui";
import type { ReactElement, ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { describeModule } from "../module-admin.ts";
import { CREATE, stepText } from "../workflow-admin.ts";

/** The step types to add, core's and then each module's. */
export function StepPalette(props: {
  stepTypes: readonly WorkflowStepTypeInfo[];
  disabled: boolean;
  describedBy?: string | undefined;
  /** The button that opens it, and what is in the button. */
  trigger: ReactElement;
  children: ReactNode;
  /** For a button with an icon only: what it says. */
  tooltip?: string;
  onAdd: (type: string) => void;
  /** The heading of the step just added, to go on from. */
  added: () => HTMLElement | null;
}) {
  const { t } = useTranslation();
  // Every definition starts with its one "create".
  const groups = Map.groupBy(
    props.stepTypes.filter(({ type }) => type !== CREATE),
    ({ moduleId }) => moduleId,
  );
  const trigger = (
    <DropdownMenuTrigger
      disabled={props.disabled}
      render={props.trigger}
      {...(props.describedBy ? { "aria-describedby": props.describedBy } : {})}
    >
      {props.children}
    </DropdownMenuTrigger>
  );
  return (
    <DropdownMenu>
      {props.tooltip === undefined ? (
        trigger
      ) : (
        <Tooltip>
          <TooltipTrigger render={trigger} />
          <TooltipContent>{props.tooltip}</TooltipContent>
        </Tooltip>
      )}
      <DropdownMenuContent
        align="start"
        className="max-block-96 min-inline-56"
        finalFocus={() => props.added() ?? true}
      >
        {[...groups].map(([moduleId, stepTypes]) => (
          <DropdownMenuGroup key={moduleId}>
            <DropdownMenuLabel>
              {moduleId === "core"
                ? t("app.workflow.steps.core")
                : describeModule(t, moduleId).name}
            </DropdownMenuLabel>
            {stepTypes.map((stepType) => (
              <DropdownMenuItem
                key={stepType.type}
                onClick={() => props.onAdd(stepType.type)}
              >
                <span className="truncate">{stepText(t, stepType)}</span>
              </DropdownMenuItem>
            ))}
          </DropdownMenuGroup>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Why there is no other step to add. */
export function StepsFull(props: { id: string }) {
  const { t } = useTranslation();
  return (
    <p id={props.id} className="text-xs text-muted-foreground">
      {t("app.workflow.steps.full", { maximum: WORKFLOW_STEPS_MAX })}
    </p>
  );
}
