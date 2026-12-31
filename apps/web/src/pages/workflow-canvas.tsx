// The canvas of a workflow definition (#173): each step a box, in order,
// with a line to the next and an approval's line back to the step it returns
// to. Where everything stands follows from the order alone
// (`workflow-layout.ts`). A box is chosen to open its form, and a step is
// added between two others; nobody places a box or draws a line. This file
// is the only one that uses
// `@xyflow/react`, and it is loaded when the canvas is opened.
import {
  BaseEdge,
  type Dimensions,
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
import { WORKFLOW_STEPS_MAX } from "@mediaapp/shared";
import type { TFunction } from "i18next";
import {
  CornerLeftUpIcon,
  type LucideIcon,
  MaximizeIcon,
  MinimizeIcon,
  PlusIcon,
  ZoomInIcon,
  ZoomOutIcon,
  createLucideIcon,
} from "lucide-react";
import {
  type KeyboardEvent,
  createContext,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import {
  APPROVE,
  type DraftStep,
  type StepProblem,
  type StepProblems,
  type WorkflowPageData,
  stepName,
  stepText,
  typeName,
} from "../workflow-admin.ts";
import {
  ADD_GAP,
  ADD_SIZE,
  BOX_WIDTH,
  type StepLayout,
  WAY_TOP,
  layoutSteps,
  outermostZoom,
  returnPath,
} from "../workflow-layout.ts";
import { isolate } from "../workspace-admin.ts";
import { StepPalette, StepsFull } from "./workflow-palette.tsx";
import { knownProblems, performerText, problemText } from "./workflow-step.tsx";

/** Between what is shown and the canvas's edges, in pixels. */
const MARGIN = 24;
/** The controls stand below what is fitted, not on it. */
const FIT = { x: MARGIN, top: MARGIN, bottom: 76 };
/** How far an arrow key moves the canvas, in pixels. */
const ARROW = 80;

const ARROWS: Record<string, readonly [number, number]> = {
  ArrowLeft: [ARROW, 0],
  ArrowRight: [-ARROW, 0],
  ArrowUp: [0, ARROW],
  ArrowDown: [0, -ARROW],
};

/** What a box and the button after it do. */
interface Editing {
  stepTypes: WorkflowPageData["stepTypes"];
  /** Says why no other step can be added, when it cannot. */
  fullId: string | undefined;
  onChoose: (key: string) => void;
  onAdd: (type: string, after: string) => void;
  added: () => HTMLElement | null;
}
const EditingContext = createContext<Editing | null>(null);

interface BoxData extends Record<string, unknown> {
  number: number;
  title: string;
  /** What kind of step it is, for one with a name of its own. */
  type: string | null;
  chosen: boolean;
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
  const editing = useContext(EditingContext);
  const addLabel = t("app.workflow.canvas.add", { number: data.number });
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
        data-step={key}
        data-chosen={data.chosen ? "" : undefined}
        className="pointer-events-auto relative flex flex-col gap-2 rounded-xl bg-card p-4 text-start text-sm inset-shadow-rim transition-[translate,box-shadow] duration-base ease-out hover:-translate-y-0.5 hover:shadow-lift data-chosen:outline-2 data-chosen:outline-foreground in-data-[surface=shell]:bg-well"
      >
        <h3 className="text-base font-semibold break-words">
          <button
            type="button"
            data-step-title
            aria-current={data.chosen || undefined}
            aria-describedby={`${id}-text`}
            onClick={() => editing?.onChoose(key)}
            className="max-inline-full cursor-pointer text-start outline-none after:absolute after:inset-0 after:rounded-xl focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-ring"
          >
            {data.title}
          </button>
        </h3>
        <div id={`${id}-text`} className="flex flex-col gap-2 break-words">
          {data.type === null ? null : (
            <p data-step-type className="text-muted-foreground">
              {data.type}
            </p>
          )}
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
      {editing ? (
        <div
          dir={data.rtl ? "rtl" : "ltr"}
          className="nopan pointer-events-auto absolute start-full"
          style={{
            top: WAY_TOP - ADD_SIZE / 2,
            marginInlineStart: ADD_GAP,
          }}
        >
          <StepPalette
            stepTypes={editing.stepTypes}
            disabled={editing.fullId !== undefined}
            describedBy={editing.fullId}
            tooltip={addLabel}
            trigger={
              <Button
                variant="secondary"
                size="icon"
                data-add-step
                aria-label={addLabel}
              />
            }
            onAdd={(type) => editing.onAdd(type, key)}
            added={editing.added}
          >
            <PlusIcon aria-hidden="true" />
          </StepPalette>
        </div>
      ) : null}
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

/**
 * As wide as there is room for: an arrow from edge to edge. The library's own
 * icons with four corners all say full screen.
 */
const FitIcon = createLucideIcon("fit", [
  ["path", { d: "M3 5v14", key: "start" }],
  ["path", { d: "M21 5v14", key: "end" }],
  ["path", { d: "M7 12h10", key: "across" }],
  ["path", { d: "m10 9-3 3 3 3", key: "to-start" }],
  ["path", { d: "m14 9 3 3-3 3", key: "to-end" }],
]);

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
  /** The step whose form is open. */
  chosen: string | null;
  onChoose: (key: string) => void;
  onAdd: (type: string, after: string) => void;
  /** The heading of the form of the step just added. */
  added: () => HTMLElement | null;
  /** Whether the canvas and the form fill the screen. */
  fullScreen: boolean;
  onFullScreen: () => void;
}) {
  const { t } = useTranslation();
  const { steps, data, problems, chosen, fullScreen } = props;
  const rtl = useDirection() === "rtl";
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const flow = useRef<ReactFlowInstance<StepNode> | null>(null);
  /** How large the canvas was when it was last looked at. */
  const was = useRef({ width: 0, height: 0 });
  /** Whether a mouse or a finger is what gives the focus now. */
  const pressed = useRef(false);
  // As the library measured them: a box that changes keeps its lines.
  const [sizes, setSizes] = useState<Record<string, Dimensions>>({});
  const full = steps.length >= WORKFLOW_STEPS_MAX;

  const layout = useMemo(() => layoutSteps(steps, rtl), [steps, rtl]);
  const nodes = useMemo(() => {
    const titles = new Map(
      steps.map((step, index) => [
        step.key,
        t("app.workflow.step.numbered", {
          number: index + 1,
          name: stepName(t, data.stepTypes, step),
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
        ...(sizes[step.key] ? { measured: sizes[step.key] } : {}),
        domAttributes: { "aria-roledescription": undefined },
        data: {
          number: index + 1,
          title: titles.get(step.key) ?? "",
          type:
            step.name.trim() === ""
              ? null
              : typeName(t, data.stepTypes, step.type),
          chosen: step.key === chosen,
          performer: system
            ? t("app.workflow.step.system")
            : performerText(t, step, data),
          exceptions:
            !system &&
            step.performer.kind === "person" &&
            step.performer.exceptions.length > 0,
          // Not isolated again: a name inside is, and the number stays before it.
          returnTo: returnTo ?? null,
          problems: problemLines(t, step, data, problems.get(step.key) ?? []),
          arrives: layout.arrives,
          leaves: layout.leaves,
          rtl,
        },
      };
    });
  }, [steps, data, problems, chosen, sizes, layout, rtl, t]);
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
    const { x, y, width } = layout.area;
    const { width: across, height: down } = size();
    return getViewportForBounds(
      { x, y, width, height: tallest - y },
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

  /**
   * The library holds the top left corner when the size changes. What is
   * read from the right holds the right edge, and the middle stays in the
   * middle.
   */
  const settle = () => {
    const now = size();
    const x = rtl ? now.width - was.current.width : 0;
    const y = (now.height - was.current.height) / 2;
    was.current = now;
    if ((x === 0 && y === 0) || !flow.current) return;
    root.current?.removeAttribute("data-glide");
    const view = flow.current.getViewport();
    void flow.current.setViewport({ ...view, x: view.x + x, y: view.y + y });
  };

  /** Moves a step into view, or the button after it. */
  const show = (key: string | undefined, part: "box" | "add") => {
    settle();
    const place = layout.boxes.find((box) => box.key === key);
    const view = flow.current?.getViewport();
    if (!place || !view) return;
    const box = root.current?.querySelector<HTMLElement>(
      `[data-step="${place.key}"]`,
    );
    const after = rtl ? -ADD_GAP - ADD_SIZE : BOX_WIDTH + ADD_GAP;
    const [start, across, down] =
      part === "box"
        ? [place.x, BOX_WIDTH, box?.offsetHeight ?? 0]
        : [place.x + after, ADD_SIZE, WAY_TOP + ADD_SIZE / 2];
    const { width, height } = size();
    const x = into(
      view.x + start * view.zoom,
      across * view.zoom,
      width,
      MARGIN,
    );
    const y = into(view.y, down * view.zoom, height, FIT.bottom);
    if (x !== 0 || y !== 0) {
      go({ x: view.x + x, y: view.y + y, zoom: view.zoom });
    }
  };
  // The chosen step stays in view: when it is added or moved, and when its
  // form takes a part of the width.
  const latest = useRef({ show, settle });
  useEffect(() => {
    latest.current = { show, settle };
  });
  const chosenX = layout.boxes.find(({ key }) => key === chosen)?.x;
  useEffect(() => {
    if (chosen !== null) latest.current.show(chosen, "box");
  }, [chosen, chosenX, fullScreen]);
  useEffect(() => {
    const observer = new ResizeObserver(() => latest.current.settle());
    if (root.current) observer.observe(root.current);
    return () => observer.disconnect();
  }, [rtl]);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    // The palette is opened from here, but its keys are its own.
    if (!event.currentTarget.contains(event.target as Element)) return;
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

  const editing: Editing = {
    stepTypes: data.stepTypes,
    fullId: full ? `${id}-full` : undefined,
    onChoose: props.onChoose,
    onAdd: props.onAdd,
    added: props.added,
  };
  const controls: [string, LucideIcon, () => void][] = [
    ["in", ZoomInIcon, () => zoom("zoomIn")],
    ["out", ZoomOutIcon, () => zoom("zoomOut")],
    ["fit", FitIcon, () => go(whole())],
    fullScreen
      ? ["leave", MinimizeIcon, props.onFullScreen]
      : ["full", MaximizeIcon, props.onFullScreen],
  ];

  return (
    <div
      className={`flex flex-col gap-2 ${fullScreen ? "min-block-0 flex-1" : ""}`}
    >
      <Card
        className={`p-0 ${fullScreen ? "min-block-0 flex-1" : "block-120 max-block-[70dvh]"}`}
      >
        <EditingContext value={editing}>
          <ReactFlow
            // The other direction is another drawing, seen from its start.
            key={rtl ? "rtl" : "ltr"}
            ref={root}
            tabIndex={0}
            aria-label={t("app.workflow.canvas.label")}
            aria-describedby={`${id}-help`}
            data-canvas
            // Clipped, not scrolled: a focused step is moved into view by
            // `show`, and the browser would scroll to it as well.
            className="overflow-clip! rounded-2xl [--xy-attribution-background-color:transparent] [--xy-background-color:transparent] [&_.react-flow\_\_attribution]:m-3 [--xy-edge-stroke-width:1.5] [--xy-edge-stroke:var(--muted-foreground)] [&_.react-flow\_\_attribution_a]:text-muted-foreground [&[data-glide]_.react-flow\_\_viewport]:transition-transform [&[data-glide]_.react-flow\_\_viewport]:duration-base [&[data-glide]_.react-flow\_\_viewport]:ease-out"
            nodes={nodes}
            edges={edges}
            nodeTypes={nodeTypes}
            edgeTypes={edgeTypes}
            defaultMarkerColor={null}
            minZoom={outermost}
            maxZoom={2}
            // The order places the boxes and draws the lines: nothing on it is
            // dragged, joined or deleted.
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
              was.current = size();
              const { width } = was.current;
              // Text and buttons start at their own size, never smaller.
              void instance.setViewport(
                view.zoom === 1
                  ? view
                  : {
                      x: rtl ? width - MARGIN : MARGIN,
                      y: MARGIN - layout.area.y,
                      zoom: 1,
                    },
              );
              // Its form may be open already.
              if (chosen !== null) show(chosen, "box");
            }}
            // A hand that slips a little still presses a box.
            paneDragThreshold={5}
            onMoveStart={(event) => {
              // Under a hand it follows at once.
              if (event) root.current?.removeAttribute("data-glide");
            }}
            onKeyDown={onKeyDown}
            onNodesChange={(changes) => {
              for (const change of changes) {
                if (change.type !== "dimensions" || !change.dimensions)
                  continue;
                const { id: key, dimensions } = change;
                setSizes((now) => ({ ...now, [key]: dimensions }));
              }
            }}
            onMouseDownCapture={() => {
              pressed.current = true;
              setTimeout(() => {
                pressed.current = false;
              });
            }}
            onFocus={({ target }) => {
              // The keyboard went to a step: it comes into view. What is
              // pressed stays under the hand.
              if (pressed.current) return;
              const node = target.closest<HTMLElement>(".react-flow__node");
              show(
                node?.dataset["id"],
                target.closest("[data-step]") ? "box" : "add",
              );
            }}
          >
            <Panel
              position={rtl ? "bottom-right" : "bottom-left"}
              dir={rtl ? "rtl" : "ltr"}
              className="flex rounded-full bg-card shadow-lift inset-shadow-rim in-data-[surface=shell]:bg-well"
            >
              {controls.map(([name, Icon, act], index) => {
                const label = t(`app.workflow.canvas.${name}`);
                return (
                  // By its place: the last stays the same button, with the
                  // focus on it, when it turns into the way back.
                  <Tooltip key={index}>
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
        </EditingContext>
      </Card>
      {full ? <StepsFull id={`${id}-full`} /> : null}
      <p id={`${id}-help`} className="text-xs text-muted-foreground">
        {t("app.workflow.canvas.help")}
      </p>
    </div>
  );
}
