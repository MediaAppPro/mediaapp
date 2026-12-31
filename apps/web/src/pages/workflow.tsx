// Settings → Workflows → one definition (#173), new or saved, for those who
// hold `workflows.manage`: its steps in order, saved together as a new
// version, and the switch that turns it on. The server checks the whole
// definition; what it refuses is shown at the step it is about.
import {
  WORKFLOW_ERRORS,
  WORKFLOW_STEPS_MAX,
  type Workflow,
  type WorkflowStepInput,
  type WorkflowStepTypeInfo,
} from "@mediaapp/shared";
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  PageHeader,
  SegmentedControl,
  SegmentedControlItem,
  Switch,
} from "@mediaapp/ui";
import {
  type ErrorComponentProps,
  Link,
  getRouteApi,
  useBlocker,
  useNavigate,
} from "@tanstack/react-router";
import { PlusIcon } from "lucide-react";
import {
  type ReactNode,
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import { type Api, ApiError } from "../api.ts";
import { errorMessage } from "../explain.ts";
import { useFullScreen } from "../full-screen.ts";
import { Choice, NONE } from "../items/choice.tsx";
import { entryName, offered } from "../items/data.ts";
import { PanelBoundary } from "../items/panels.tsx";
import {
  CREATE,
  type DraftStep,
  NO_PROBLEMS,
  type StepProblems,
  type WorkflowPageData,
  draftOf,
  insertStep,
  moveStep,
  newStep,
  problemsIn,
  removeStep,
  saveWorkflow,
  setWorkflowActive,
  toInput,
  withoutParts,
  workflowName,
} from "../workflow-admin.ts";
import {
  WORKFLOW_VIEWS,
  type WorkflowView,
  useWorkflowView,
} from "../workflow-view.ts";
import { Failure } from "./entry.tsx";
import { SettingsHeader } from "./settings-nav.tsx";
import { Failed, Loading } from "./states.tsx";
import { StepPalette, StepsFull } from "./workflow-palette.tsx";
import { StepCard } from "./workflow-step.tsx";

// Its library is a good part of the app's size: it comes when it is opened.
// React keeps a failed load as failed, so the next attempt needs another one.
const loadCanvas = () =>
  lazy(() =>
    import("./workflow-canvas.tsx").catch((error: unknown) => {
      canvas = loadCanvas();
      throw error;
    }),
  );
let canvas = loadCanvas();

const route = getRouteApi("/settings/workflows/$workflowId");
const newRoute = getRouteApi("/settings/workflows/new");

function Header(props: {
  title: ReactNode;
  description?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <SettingsHeader
      actions={props.children}
      header={(actions) => (
        <PageHeader title={props.title} description={props.description}>
          {actions}
        </PageHeader>
      )}
    />
  );
}

/** What a new definition is for. */
interface Target {
  typeId: string | null;
  programmeId: string | null;
}

/** Adds a step after the last. */
function AddStep(props: {
  stepTypes: readonly WorkflowStepTypeInfo[];
  full: boolean;
  onAdd: (type: string) => void;
  /** The heading of the step just added, to go on from. */
  added: () => HTMLElement | null;
}) {
  const { t } = useTranslation();
  const fullId = useId();
  return (
    <div className="flex flex-col items-start gap-2">
      <StepPalette
        stepTypes={props.stepTypes}
        disabled={props.full}
        describedBy={props.full ? fullId : undefined}
        trigger={<Button variant="secondary" data-add-step />}
        onAdd={props.onAdd}
        added={props.added}
      >
        <PlusIcon aria-hidden="true" />
        {t("app.workflow.steps.add")}
      </StepPalette>
      {props.full ? <StepsFull id={fullId} /> : null}
    </div>
  );
}

/**
 * The page's content. `onSave` and `onSwitch` reject with what the server
 * answered; `onDirty` hears whether there is something to lose.
 */
export function WorkflowEditor(props: {
  data: WorkflowPageData;
  /** Whose choice of view it is. */
  userId: string;
  onSave: (
    target: { workflowId: string } | (Target & { typeId: string }),
    steps: WorkflowStepInput[],
  ) => Promise<Workflow>;
  onSwitch: (workflowId: string, active: boolean) => Promise<Workflow>;
  onDirty: (dirty: boolean) => void;
}) {
  const { t } = useTranslation();
  const { data, onDirty } = props;
  const { stepTypes } = data;
  const id = useId();
  const [view, setView] = useWorkflowView(props.userId);
  const [WorkflowCanvas, setCanvas] = useState(() => canvas);
  /** Around the steps, in either view. */
  const list = useRef<HTMLDivElement>(null);
  /** Around the canvas and the form beside it. */
  const area = useRef<HTMLDivElement>(null);
  const fullScreen = useFullScreen(area);
  const targetRow = useRef<HTMLDivElement>(null);
  const focus = useRef<(() => void) | null>(null);
  const added = useRef<string | null>(null);

  const [saved, setSaved] = useState(data.workflow);
  const [target, setTarget] = useState<Target>({
    typeId: null,
    programmeId: null,
  });
  const [steps, setSteps] = useState<DraftStep[]>(() =>
    data.workflow
      ? draftOf(stepTypes, data.workflow.steps)
      : [newStep(stepTypes, CREATE)],
  );
  const written = (of: readonly DraftStep[]) =>
    JSON.stringify(toInput(stepTypes, of));
  // What the server has, or how a new definition starts.
  const [baseline, setBaseline] = useState(() => written(steps));
  const [problems, setProblems] = useState<StepProblems>(NO_PROBLEMS);
  const [failure, setFailure] = useState<unknown>(null);
  const [typeMissing, setTypeMissing] = useState(false);
  const [busy, setBusy] = useState(false);
  /** Said near Save. */
  const [status, setStatus] = useState("");
  /** Said for a screen reader only: what a button on a step did. */
  const [announcement, setAnnouncement] = useState("");

  const dirty = written(steps) !== baseline || target.typeId !== null;
  useEffect(() => onDirty(dirty), [onDirty, dirty]);
  // Where the keyboard goes on, once the page shows the change.
  useEffect(() => {
    focus.current?.();
    focus.current = null;
  });

  /** The step chosen on the canvas, whose form is open. */
  const [chosen, setChosen] = useState<string | null>(null);

  /** A step where it is seen: its card in the list, its box on the canvas. */
  const titleOf = (key: string | undefined) =>
    list.current?.querySelector<HTMLElement>(
      `[data-step="${key}"] [data-step-title]`,
    ) ?? null;
  /** Its form: the card in the list, and what is open beside the canvas. */
  const formOf = (key: string | null) =>
    list.current?.querySelector<HTMLElement>(`[data-step-form="${key}"]`);
  const formTitle = (key: string | null) =>
    formOf(key)?.querySelector<HTMLElement>("[data-step-title]") ?? null;

  const refused = (error: unknown, keys: readonly string[]) => {
    const found = problemsIn(error, keys);
    setProblems(found ?? NO_PROBLEMS);
    setFailure(error);
    const first = keys.find((key) => found?.has(key));
    if (first !== undefined) focus.current = () => titleOf(first)?.focus();
  };

  const existing = saved
    ? undefined
    : data.workflows.find(
        (one) =>
          one.typeId === target.typeId &&
          one.programmeId === target.programmeId,
      );
  const exists =
    existing !== undefined ||
    (failure instanceof ApiError && failure.code === WORKFLOW_ERRORS.exists);

  const save = async () => {
    if (busy) return;
    setStatus("");
    const { typeId, programmeId } = target;
    if (!saved && (typeId === null || existing)) {
      setTypeMissing(typeId === null);
      targetRow.current?.querySelector("button")?.focus();
      return;
    }
    // Something refused may be put right by saving alone: a setting its type
    // no longer has is left out of what is sent.
    if (saved && !dirty && problems.size === 0) {
      setStatus(t("app.workflow.unchanged"));
      return;
    }
    const sent = toInput(stepTypes, steps);
    const keys = steps.map(({ key }) => key);
    setBusy(true);
    setFailure(null);
    try {
      const answer = await props.onSave(
        saved
          ? { workflowId: saved.id }
          : { typeId: typeId as string, programmeId },
        sent,
      );
      const draft = draftOf(stepTypes, answer.steps, keys);
      setSaved(answer);
      setBaseline(written(draft));
      setTarget({ typeId: null, programmeId: null });
      // What was changed while the save was under way is kept.
      setSteps((now) => (written(now) === JSON.stringify(sent) ? draft : now));
      setProblems(NO_PROBLEMS);
      setStatus(t("app.workflow.saved", { version: answer.version }));
    } catch (error) {
      refused(error, keys);
    } finally {
      setBusy(false);
    }
  };

  const turn = async (active: boolean) => {
    if (busy || !saved) return;
    const keys = steps.map(({ key }) => key);
    setBusy(true);
    setFailure(null);
    setStatus("");
    try {
      const answer = await props.onSwitch(saved.id, active);
      setSaved(answer);
      if (answer.version !== saved.version) {
        // Someone else saved since: show what was switched, but keep what
        // was changed here.
        const draft = draftOf(stepTypes, answer.steps);
        setBaseline(written(draft));
        setSteps((now) => (written(now) === baseline ? draft : now));
      }
      setProblems(NO_PROBLEMS);
    } catch (error) {
      refused(error, keys);
    } finally {
      setBusy(false);
    }
  };

  /** The order changed: what was wrong with the order may not be any more. */
  const reordered = (next: DraftStep[], said: string) => {
    setSteps(next);
    setStatus("");
    setAnnouncement(said);
    setProblems((now) =>
      next.reduce(
        (left, { key }) =>
          withoutParts(
            left,
            key,
            (part) => part === "return" || part === "step",
          ),
        now,
      ),
    );
  };

  const add = (type: string, after?: string) => {
    const step = newStep(stepTypes, type);
    added.current = step.key;
    setSteps((now) => insertStep(now, step, after));
    if (view === "canvas") setChosen(step.key);
    setStatus("");
  };
  const addedTitle = () => {
    const title = formTitle(added.current);
    added.current = null;
    return title;
  };
  const choose = (key: string) => {
    if (key === chosen) formTitle(key)?.focus();
    else {
      setChosen(key);
      focus.current = () => formTitle(key)?.focus();
    }
  };
  const chosenAt = steps.findIndex(({ key }) => key === chosen);

  /** A step's form: the same in the list and beside the canvas. */
  const card = (index: number, beside = false) => {
    const { key } = steps[index] as DraftStep;
    return (
      <StepCard
        key={key}
        steps={steps}
        index={index}
        data={data}
        ofProgramme={(saved ?? target).programmeId !== null}
        problems={problems.get(key) ?? []}
        onChange={(next, changed) => {
          setSteps((now) =>
            now.map((one) => (one.key === next.key ? next : one)),
          );
          setProblems((now) => withoutParts(now, key, changed));
          setStatus("");
        }}
        onMove={(by) => {
          reordered(
            moveStep(steps, key, by),
            t("app.workflow.step.moved", { number: index + 1 + by }),
          );
          // The button moved with its step; at an end it is off.
          focus.current = () => {
            const button = (way: string) =>
              formOf(key)?.querySelector<HTMLButtonElement>(
                `[data-move="${way}"]:not(:disabled)`,
              );
            (by === -1
              ? (button("up") ?? button("down"))
              : (button("down") ?? button("up"))
            )?.focus();
          };
        }}
        onRemove={() => {
          const next = removeStep(steps, key);
          reordered(next, t("app.workflow.step.removed"));
          setChosen(null);
          const beside = next[Math.min(index, next.length - 1)]?.key;
          focus.current = () => titleOf(beside)?.focus();
        }}
        {...(beside
          ? {
              onClose: () => {
                setChosen(null);
                focus.current = () => titleOf(key)?.focus();
              },
            }
          : {})}
      />
    );
  };

  const name = saved ? workflowName(t, data, saved) : null;
  // The first save goes on to the definition's own page: nothing typed until
  // then would be kept.
  const creating = busy && !saved;
  const switchOff = saved !== null && !saved.active && dirty;
  return (
    <>
      <Header
        title={
          name ? (
            <>
              <bdi>{name.type}</bdi>
              {name.programme === null ? null : (
                <>
                  {t("app.items.list.separator")}
                  <bdi>{name.programme}</bdi>
                </>
              )}
            </>
          ) : (
            t("app.workflows.create")
          )
        }
        description={
          saved
            ? t("app.workflow.version", { version: saved.version })
            : t("app.workflow.new.description")
        }
      >
        {saved ? (
          <div className="flex min-block-11 flex-wrap items-center gap-x-3 gap-y-1">
            <Switch
              aria-labelledby={`${id}-switch`}
              {...(switchOff ? { "aria-describedby": `${id}-save-first` } : {})}
              checked={saved.active}
              disabled={switchOff}
              data-workflow-switch
              onCheckedChange={(on) => void turn(on)}
            />
            <span id={`${id}-switch`} className="text-sm font-medium">
              {t("app.workflow.switch")}
            </span>
            {switchOff ? (
              <span
                id={`${id}-save-first`}
                className="text-xs text-muted-foreground"
              >
                {t("app.workflow.switch.save_first")}
              </span>
            ) : null}
          </div>
        ) : null}
      </Header>
      {failure && !(exists && !saved) ? (
        <Failure>{errorMessage(t, failure)}</Failure>
      ) : null}
      {saved ? null : (
        <div inert={creating} className="flex flex-col gap-2">
          <div ref={targetRow} className="flex flex-wrap gap-2">
            <Choice
              label={t("app.workflows.type")}
              value={target.typeId ?? NONE}
              placeholder={t("app.workflow.choose")}
              options={offered(data.types).map((type) => ({
                value: type.id,
                label: entryName(t, "type", type),
              }))}
              invalid={typeMissing || exists}
              describedBy={typeMissing || exists ? `${id}-target` : undefined}
              hook="type"
              onChange={(typeId) => {
                setTypeMissing(false);
                setFailure(null);
                setTarget({ ...target, typeId });
              }}
            />
            <Choice
              label={t("app.workflows.programme")}
              value={target.programmeId ?? NONE}
              none={t("app.workflows.programme.any")}
              options={offered(data.programmes).map((programme) => ({
                value: programme.id,
                label: programme.name,
              }))}
              hook="programme"
              onChange={(next) => {
                setFailure(null);
                setTarget({
                  ...target,
                  programmeId: next === NONE ? null : next,
                });
              }}
            />
          </div>
          {typeMissing || exists ? (
            <p
              id={`${id}-target`}
              role="alert"
              className="text-sm font-medium text-destructive"
            >
              {t(
                typeMissing
                  ? "app.workflow.type.missing"
                  : "app.error.workflow.exists",
              )}{" "}
              {existing ? (
                <Link
                  to="/settings/workflows/$workflowId"
                  params={{ workflowId: existing.id }}
                  className="underline underline-offset-4"
                >
                  {t("app.workflow.open_existing")}
                </Link>
              ) : null}
            </p>
          ) : null}
        </div>
      )}
      <section
        aria-labelledby={`${id}-steps`}
        inert={creating}
        className="flex flex-col gap-3"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 id={`${id}-steps`} className="text-base font-semibold">
            {t("app.workflow.steps")}
          </h2>
          <SegmentedControl
            aria-label={t("app.workflow.view")}
            data-view
            value={view}
            onValueChange={(next) => {
              setCanvas(() => canvas);
              setView(next as WorkflowView);
            }}
          >
            {WORKFLOW_VIEWS.map((option) => (
              <SegmentedControlItem key={option} value={option}>
                {t(`app.workflow.view.${option}`)}
              </SegmentedControlItem>
            ))}
          </SegmentedControl>
        </div>
        <div ref={list}>
          {view === "canvas" ? (
            <div
              ref={area}
              data-full-screen={fullScreen.on || undefined}
              className={`grid grid-cols-1 gap-3 ${chosenAt < 0 ? "" : "xl:grid-cols-3"} ${
                fullScreen.on
                  ? `fixed inset-0 z-50 bg-card p-3 in-data-[surface=shell]:bg-background xl:grid-rows-1 ${chosenAt < 0 ? "grid-rows-1" : "grid-rows-2"}`
                  : "items-start"
              }`}
            >
              {fullScreen.on ? (
                <span className="absolute" {...fullScreen.guard("start")} />
              ) : null}
              <div className="flex min-inline-0 flex-col xl:col-span-2">
                <PanelBoundary
                  fallback={
                    <p role="alert" className="text-sm text-muted-foreground">
                      {t("app.items.panel.failed")}
                    </p>
                  }
                >
                  <Suspense fallback={<Loading />}>
                    <WorkflowCanvas
                      steps={steps}
                      data={data}
                      problems={problems}
                      chosen={chosen}
                      onChoose={choose}
                      onAdd={add}
                      added={addedTitle}
                      fullScreen={fullScreen.on}
                      onFullScreen={fullScreen.toggle}
                    />
                  </Suspense>
                </PanelBoundary>
              </div>
              {chosenAt < 0 ? null : (
                <div
                  className={
                    fullScreen.on
                      ? "min-block-0 overflow-y-auto overscroll-contain rounded-2xl"
                      : "min-inline-0"
                  }
                >
                  {card(chosenAt, true)}
                </div>
              )}
              {/* Here, so that it is said in full screen too. */}
              <p role="status" className="sr-only">
                {announcement}
              </p>
              {fullScreen.on ? (
                <span className="absolute" {...fullScreen.guard("end")} />
              ) : null}
            </div>
          ) : (
            <ol role="list" className="flex flex-col gap-3">
              {steps.map((_, index) => card(index))}
            </ol>
          )}
        </div>
        {view === "canvas" ? null : (
          <AddStep
            stepTypes={stepTypes}
            full={steps.length >= WORKFLOW_STEPS_MAX}
            onAdd={add}
            added={addedTitle}
          />
        )}
      </section>
      {view === "canvas" ? null : (
        <p role="status" className="sr-only">
          {announcement}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-3">
        <Button aria-busy={busy} data-save onClick={() => void save()}>
          {t("app.workflow.save")}
        </Button>
        <p role="status" className="text-sm text-muted-foreground">
          {status}
        </p>
      </div>
    </>
  );
}

/**
 * The editor with the server behind it. Leaving with something unsaved is
 * asked about first.
 */
function Editor(props: { data: WorkflowPageData; userId: string; api: Api }) {
  const { t } = useTranslation();
  const { api } = props;
  const navigate = useNavigate();
  const dirty = useRef(false);
  const onDirty = useCallback((next: boolean) => {
    dirty.current = next;
  }, []);
  const leaving = useBlocker({
    shouldBlockFn: useCallback(() => dirty.current, []),
    enableBeforeUnload: useCallback(() => dirty.current, []),
    withResolver: true,
  });
  return (
    <>
      <WorkflowEditor
        data={props.data}
        userId={props.userId}
        onDirty={onDirty}
        onSave={async (target, steps) => {
          const saved = await saveWorkflow(api, target, steps);
          if (!("workflowId" in target)) {
            dirty.current = false;
            await navigate({
              to: "/settings/workflows/$workflowId",
              params: { workflowId: saved.id },
              replace: true,
            });
            // Its page is another one, with a Save of its own to go on from.
            document.querySelector<HTMLElement>("[data-save]")?.focus();
          }
          return saved;
        }}
        onSwitch={(workflowId, active) =>
          setWorkflowActive(api, workflowId, active)
        }
      />
      <Dialog
        open={leaving.status === "blocked"}
        onOpenChange={(open) => {
          if (!open) leaving.reset?.();
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("app.workflow.leave.title")}</DialogTitle>
            <DialogDescription>
              {t("app.workflow.leave.description")}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="secondary" onClick={() => leaving.reset?.()}>
              {t("app.workflow.leave.stay")}
            </Button>
            <Button onClick={() => leaving.proceed?.()}>
              {t("app.workflow.leave.confirm")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

export function WorkflowPage() {
  const data = route.useLoaderData();
  const { api, user } = route.useRouteContext();
  if (!api || !user) return null;
  // Another definition's page is another editor.
  return (
    <Editor key={data.workflow?.id} data={data} userId={user.id} api={api} />
  );
}

export function WorkflowNewPage() {
  const data = newRoute.useLoaderData();
  const { api, user } = newRoute.useRouteContext();
  if (!api || !user) return null;
  return <Editor data={data} userId={user.id} api={api} />;
}

function LoadingHeader() {
  const { t } = useTranslation();
  return <Header title={t("app.workflows.title")} />;
}

export function WorkflowLoading() {
  return (
    <>
      <LoadingHeader />
      <Loading />
    </>
  );
}

export function WorkflowFailed({ error }: ErrorComponentProps) {
  return (
    <>
      <LoadingHeader />
      <Failed error={error} />
    </>
  );
}
