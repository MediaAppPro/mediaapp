// The canvas of a workflow definition (#173): each step a box, in order,
// with a line to the next and an approval's line back to the step it returns
// to. Where everything stands follows from the order alone
// (`workflow-layout.ts`). This file is the only one that uses
// `@xyflow/react`, and it is loaded when the canvas is opened.
import {
  BaseEdge,
  type Edge,
  type EdgeProps,
  Handle,
  MarkerType,
  type Node,
  type NodeProps,
  Panel,
  Position,
  ReactFlow,
  type ReactFlowInstance,
  type Viewport,
  getViewportForBounds,
} from "@xyflow/react";
import "@xyflow/react/base.css";
import {
  Button,
  Card,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
  useDirection,
} from "@mediaapp/ui";
import type { TFunction } from "i18next";
import {
  CornerLeftUpIcon,
  type LucideIcon,
  MaximizeIcon,
  ZoomInIcon,
  ZoomOutIcon,
} from "lucide-react";
import { type KeyboardEvent, useId, useMemo, useRef } from "react";
import { useTranslation } from "react-i18next";
import {
  APPROVE,
  type DraftStep,
  type StepProblem,
  type StepProblems,
  type WorkflowPageData,
  stepText,
} from "../workflow-admin.ts";
import {
  BOX_WIDTH,
  type StepLayout,
  WAY_TOP,
  layoutSteps,
  outermostZoom,
  returnPath,
} from "../workflow-layout.ts";
import { isolate } from "../workspace-admin.ts";
import {
  knownProblems,
  performerText,
  problemText,
  stepName,
} from "./workflow-step.tsx";

/** Between what is shown and the canvas's edges, in pixels. */
const MARGIN = 24;
/** The controls stand below what is fitted, not on it. */
const FIT = { x: MARGIN, top: MARGIN, bottom: 76 };
/** Below this the text of a box is too small to start with. */
const READABLE = 0.85;
/** How far an arrow key moves the canvas, in pixels. */
const ARROW = 80;

const ARROWS: Record<string, readonly [number, number]> = {
  ArrowLeft: [ARROW, 0],
  ArrowRight: [-ARROW, 0],
  ArrowUp: [0, ARROW],
  ArrowDown: [0, -ARROW],
};

interface BoxData extends Record<string, unknown> {
  title: string;
  performer: string;
  /** Whether someone else does it in some programmes. */
  exceptions: boolean;
  /** The step an approval returns to, by number and name. */
  returnTo: string | null;
  problems: readonly string[];
  arrives: number;
  leaves: number;
  rtl: boolean;
}
type StepNode = Node<BoxData, "step">;
type ReturnEdge = Edge<{ level: number }, "return">;

/** One line per problem; one about a part of the step names the part. */
function problemLines(
  t: TFunction,
  step: DraftStep,
  data: WorkflowPageData,
  problems: readonly StepProblem[],
): string[] {
  const stepType = data.stepTypes.find(({ type }) => type === step.type);
  const lines = knownProblems(stepType, problems).map((problem) => {
    const [kind, name] = problem.part.split(":");
    const part =
      kind === "setting" && stepType && name
        ? stepText(t, stepType, name)
        : kind === "exception"
          ? (data.programmes.find(({ id }) => id === name)?.name ??
            t("app.workflow.programme.gone"))
          : null;
    const text = problemText(t, problem);
    return part === null ? text : `${isolate(part)}: ${text}`;
  });
  // Two programmes that are gone read the same: said once.
  return [...new Set(lines)];
}

const HANDLE = "opacity-0";

/** A step: its number and name, who does it and where it returns to. */
function StepBox({ id: key, data }: NodeProps<StepNode>) {
  const { t } = useTranslation();
  const id = useId();
  const [start, end] = data.rtl
    ? [Position.Right, Position.Left]
    : [Position.Left, Position.Right];
  return (
    <>
      <Handle
        id="in"
        type="target"
        position={start}
        isConnectable={false}
        className={HANDLE}
        style={{ top: WAY_TOP }}
      />
      <Handle
        id="arrives"
        type="target"
        position={Position.Top}
        isConnectable={false}
        className={HANDLE}
        style={{ left: data.arrives }}
      />
      <div
        dir={data.rtl ? "rtl" : "ltr"}
        role="group"
        tabIndex={0}
        aria-labelledby={`${id}-title`}
        aria-describedby={`${id}-text`}
        data-step={key}
        className="flex flex-col gap-2 rounded-xl bg-card p-4 text-start text-sm inset-shadow-rim in-data-[surface=shell]:bg-well"
      >
        <h3
          id={`${id}-title`}
          tabIndex={-1}
          data-step-title
          // The keyboard is sent here when the step is refused.
          aria-describedby={
            data.problems.length === 0 ? undefined : `${id}-problems`
          }
          className="rounded-lg text-base font-semibold break-words"
        >
          {data.title}
        </h3>
        <div id={`${id}-text`} className="flex flex-col gap-2 break-words">
          <p className="text-muted-foreground">{data.performer}</p>
          {data.exceptions ? (
            <p className="text-xs text-muted-foreground">
              {t("app.workflow.exceptions")}
            </p>
          ) : null}
          {data.returnTo === null ? null : (
            <p className="flex items-start gap-2 text-muted-foreground">
              <CornerLeftUpIcon
                aria-hidden="true"
                className="mbs-0.5 block-4 inline-4 shrink-0 rtl:-scale-x-100"
              />
              <span className="min-inline-0">
                {t("app.workflow.canvas.returns", { step: data.returnTo })}
              </span>
            </p>
          )}
          {data.problems.length === 0 ? null : (
            <div
              id={`${id}-problems`}
              data-problem
              className="flex flex-col gap-1 font-medium text-destructive"
            >
              {data.problems.map((problem) => (
                <p key={problem}>{problem}</p>
              ))}
            </div>
          )}
        </div>
      </div>
      <Handle
        id="leaves"
        type="source"
        position={Position.Top}
        isConnectable={false}
        className={HANDLE}
        style={{ left: data.leaves }}
      />
      <Handle
        id="out"
        type="source"
        position={end}
        isConnectable={false}
        className={HANDLE}
        style={{ top: WAY_TOP }}
      />
    </>
  );
}

/** The way back of an approval, above the boxes. */
function ReturnLine(props: EdgeProps<ReturnEdge>) {
  return (
    <BaseEdge
      path={returnPath(
        { x: props.sourceX, y: props.sourceY },
        { x: props.targetX, y: props.targetY },
        props.data?.level ?? 1,
      )}
      className="[stroke-dasharray:6_5]"
      {...(props.markerEnd ? { markerEnd: props.markerEnd } : {})}
    />
  );
}

const nodeTypes = { step: StepBox };
const edgeTypes = { return: ReturnLine };

/** What a line says is in the boxes: their order, and where one returns to. */
const LINE = {
  domAttributes: { "aria-hidden": true },
  markerEnd: { type: MarkerType.ArrowClosed },
} as const;

function linesOf(layout: StepLayout): Edge[] {
  return [
    ...layout.ways.map(({ from, to }) => ({
      ...LINE,
      id: `way:${to}`,
      type: "straight",
      source: from,
      sourceHandle: "out",
      target: to,
      targetHandle: "in",
    })),
    ...layout.returns.map(({ from, to, level }) => ({
      ...LINE,
      id: `return:${from}`,
      type: "return",
      source: from,
      sourceHandle: "leaves",
      target: to,
      targetHandle: "arrives",
      data: { level },
    })),
  ];
}

/** How far to move so that `size` from `start` is inside `view`. */
function into(start: number, size: number, view: number, end: number): number {
  if (start + size > view - end) {
    return Math.max(view - end - size, MARGIN) - start;
  }
  return start < MARGIN ? MARGIN - start : 0;
}

export default function WorkflowCanvas(props: {
  steps: readonly DraftStep[];
  data: WorkflowPageData;
  problems: StepProblems;
}) {
  const { t } = useTranslation();
  const { steps, data, problems } = props;
  const rtl = useDirection() === "rtl";
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const flow = useRef<ReactFlowInstance<StepNode> | null>(null);

  const layout = useMemo(() => layoutSteps(steps, rtl), [steps, rtl]);
  const nodes = useMemo(() => {
    const titles = new Map(
      steps.map(({ key, type }, index) => [
        key,
        t("app.workflow.step.numbered", {
          number: index + 1,
          name: stepName(t, data.stepTypes, type),
        }),
      ]),
    );
    return steps.map((step, index): StepNode => {
      const system =
        data.stepTypes.find(({ type }) => type === step.type)?.performedBy ===
        "system";
      const returnTo =
        step.type === APPROVE ? titles.get(step.returnTo ?? "") : undefined;
      return {
        id: step.key,
        type: "step",
        position: { x: layout.boxes[index]?.x ?? 0, y: 0 },
        width: BOX_WIDTH,
        domAttributes: { "aria-roledescription": undefined },
        data: {
          title: titles.get(step.key) ?? "",
          performer: system
            ? t("app.workflow.step.system")
            : performerText(t, step, data),
          exceptions:
            !system &&
            step.performer.kind === "person" &&
            step.performer.exceptions.length > 0,
          returnTo: returnTo === undefined ? null : isolate(returnTo),
          problems: problemLines(t, step, data, problems.get(step.key) ?? []),
          arrives: layout.arrives,
          leaves: layout.leaves,
          rtl,
        },
      };
    });
  }, [steps, data, problems, layout, rtl, t]);
  const edges = useMemo(() => linesOf(layout), [layout]);

  const outermost = outermostZoom(
    layout,
    Math.max(...nodes.map(({ data }) => data.problems.length), 0),
  );

  /** The size of the canvas on the page. */
  const size = () => ({
    width: root.current?.clientWidth ?? 0,
    height: root.current?.clientHeight ?? 0,
  });
  /** Everything there is, the returns above the boxes too. */
  const whole = (): Viewport => {
    const boxes = root.current?.querySelectorAll<HTMLElement>("[data-step]");
    const tallest = Math.max(
      ...[...(boxes ?? [])].map((box) => box.offsetHeight),
      0,
    );
    const { y, width } = layout.area;
    const { width: across, height: down } = size();
    return getViewportForBounds(
      { x: 0, y, width, height: tallest - y },
      across,
      down,
      outermost,
      1,
      FIT,
    );
  };
  /** Moved by a button or a key: it glides there. */
  const go = (view: Viewport) => {
    root.current?.setAttribute("data-glide", "");
    void flow.current?.setViewport(view);
  };
  const zoom = (way: "zoomIn" | "zoomOut") => {
    root.current?.setAttribute("data-glide", "");
    void flow.current?.[way]();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.ctrlKey || event.metaKey || event.altKey || !flow.current) return;
    const arrow = ARROWS[event.key];
    if (arrow) {
      const { x, y, zoom: scale } = flow.current.getViewport();
      go({ x: x + arrow[0], y: y + arrow[1], zoom: scale });
    } else if (event.key === "+" || event.key === "=") zoom("zoomIn");
    else if (event.key === "-") zoom("zoomOut");
    else if (/^[0٠۰]$/.test(event.key)) go(whole());
    else return;
    event.preventDefault();
  };

  const controls: [string, LucideIcon, () => void][] = [
    ["in", ZoomInIcon, () => zoom("zoomIn")],
    ["out", ZoomOutIcon, () => zoom("zoomOut")],
    ["fit", MaximizeIcon, () => go(whole())],
  ];

  return (
    <div className="flex flex-col gap-2">
      <Card className="block-120 max-block-[70dvh] p-0">
        <ReactFlow
          // The other direction is another drawing, seen from its start.
          key={rtl ? "rtl" : "ltr"}
          ref={root}
          tabIndex={0}
          aria-label={t("app.workflow.canvas.label")}
          aria-describedby={`${id}-help`}
          data-canvas
          className="rounded-2xl [--xy-attribution-background-color:transparent] [--xy-background-color:transparent] [&_.react-flow\_\_attribution]:m-3 [--xy-edge-stroke-width:1.5] [--xy-edge-stroke:var(--muted-foreground)] [&_.react-flow\_\_attribution_a]:text-muted-foreground [&[data-glide]_.react-flow\_\_viewport]:transition-transform [&[data-glide]_.react-flow\_\_viewport]:duration-base [&[data-glide]_.react-flow\_\_viewport]:ease-out"
          nodes={nodes}
          edges={edges}
          nodeTypes={nodeTypes}
          edgeTypes={edgeTypes}
          defaultMarkerColor={null}
          minZoom={outermost}
          maxZoom={2}
          // It is looked at: nothing on it is dragged, joined or deleted.
          nodesDraggable={false}
          nodesConnectable={false}
          nodesFocusable={false}
          edgesFocusable={false}
          elementsSelectable={false}
          deleteKeyCode={null}
          selectionKeyCode={null}
          disableKeyboardA11y
          // The library animates it itself, reduced motion or not.
          zoomOnDoubleClick={false}
          attributionPosition={rtl ? "bottom-left" : "bottom-right"}
          onInit={(instance) => {
            flow.current = instance;
            const view = whole();
            const { width } = size();
            void instance.setViewport(
              view.zoom >= READABLE
                ? view
                : {
                    x: rtl ? width - MARGIN - layout.area.width : MARGIN,
                    y: MARGIN - layout.area.y,
                    zoom: 1,
                  },
            );
          }}
          onMoveStart={(event) => {
            // Under a hand it follows at once.
            if (event) root.current?.removeAttribute("data-glide");
          }}
          onKeyDown={onKeyDown}
          onFocus={(event) => {
            // The keyboard went to a step: it comes into view.
            const box = event.target.closest<HTMLElement>("[data-step]");
            const place = layout.boxes.find(
              ({ key }) => key === box?.dataset["step"],
            );
            const view = flow.current?.getViewport();
            if (!box || !place || !view) return;
            const { width, height } = size();
            const x = into(
              view.x + place.x * view.zoom,
              BOX_WIDTH * view.zoom,
              width,
              MARGIN,
            );
            const y = into(
              view.y,
              box.offsetHeight * view.zoom,
              height,
              FIT.bottom,
            );
            if (x !== 0 || y !== 0) {
              go({ x: view.x + x, y: view.y + y, zoom: view.zoom });
            }
          }}
        >
          <Panel
            position={rtl ? "bottom-right" : "bottom-left"}
            dir={rtl ? "rtl" : "ltr"}
            className="flex rounded-full bg-card shadow-lift inset-shadow-rim in-data-[surface=shell]:bg-well"
          >
            {controls.map(([name, Icon, act]) => {
              const label = t(`app.workflow.canvas.${name}`);
              return (
                <Tooltip key={name}>
                  <TooltipTrigger
                    render={
                      <Button
                        variant="ghost"
                        size="icon"
                        aria-label={label}
                        data-canvas-control={name}
                        onClick={act}
                      />
                    }
                  >
                    <Icon aria-hidden="true" />
                  </TooltipTrigger>
                  <TooltipContent>{label}</TooltipContent>
                </Tooltip>
              );
            })}
          </Panel>
        </ReactFlow>
      </Card>
      <p id={`${id}-help`} className="text-xs text-muted-foreground">
        {t("app.workflow.canvas.help")}
      </p>
    </div>
  );
}
