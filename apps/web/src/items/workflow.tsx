// The workflow of an item, on its page (#173): its steps in order, the one
// the item is at with who has it and why it waits, what the person may do
// about it, how it ended, and its history. The server says what is allowed;
// nothing is decided here.
import {
  type ItemWorkflow as Run,
  type ItemWorkflowOpenStep,
  type ItemWorkflowStep,
  WORKFLOW_NOTE_MAX,
  type WorkflowMoveEntry,
  type WorkflowMovePage,
  workflowRunRoutes,
} from "@mediaapp/shared";
import {
  Badge,
  Button,
  Card,
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Textarea,
  useLocale,
} from "@mediaapp/ui";
import { Link } from "@tanstack/react-router";
import type { TFunction } from "i18next";
import { CheckIcon } from "lucide-react";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { type Api, ApiError } from "../api.ts";
import { errorMessage } from "../explain.ts";
import { Failure } from "../pages/entry.tsx";
import { APPROVE, CREATE, outcomeText, stepText } from "../workflow-admin.ts";
import { isolate } from "../workspace-admin.ts";
import { Choice, NONE } from "./choice.tsx";
import type { ItemWorkflowData } from "./data.ts";
import { autoDirection, formatMoment } from "./labels.ts";
import { useMorePages } from "./more.ts";

/** What the people of a workflow are named from. */
interface Names {
  people: ReadonlyMap<string, string>;
  viewerId: string | undefined;
}

/** A step's name: its type's, or the bare type while its module is off. */
function nameOf(t: TFunction, { type, moduleId, name }: ItemWorkflowStep) {
  return name === null ? type : stepText(t, { moduleId, name });
}

/** A step inside a sentence, as "step 2, Edit" needs it. */
function placeOf(
  t: TFunction,
  steps: readonly ItemWorkflowStep[],
  position: number,
): { number: number; name: string } {
  const step = steps.find((one) => one.position === position);
  return { number: position, name: isolate(step ? nameOf(t, step) : "") };
}

/** An outcome in words, as its button and the history say it. */
function outcomeName(
  t: TFunction,
  step: ItemWorkflowStep,
  outcome: string,
): string {
  if (step.type === APPROVE || step.type === CREATE) {
    return t(`app.items.workflow.outcome.${outcome}`);
  }
  return step.name === null
    ? outcome
    : outcomeText(t, { moduleId: step.moduleId, name: step.name }, outcome);
}

/** A person whose name the page does not have: a member may have none. */
const unnamed = (t: TFunction, active: boolean) =>
  t(active ? "app.items.history.member" : "app.workflow.person.gone");

/** Who does a step, before anyone has it. */
function performerText(
  t: TFunction,
  { type, performer }: ItemWorkflowStep,
  names: Names,
): string {
  if (performer === null) return t("app.workflow.step.system");
  const { kind, team, userId, active } = performer;
  if (kind === "person") {
    if (userId === names.viewerId) return t("app.items.history.you");
    return names.people.get(userId ?? "") ?? unnamed(t, active);
  }
  if (kind === "anyone") {
    return t(
      type === CREATE
        ? "app.workflow.performer.anyone.create"
        : "app.workflow.performer.anyone",
    );
  }
  const name = isolate(team?.name ?? "");
  return t(`app.items.workflow.performer.${kind}`, {
    team: team?.archived ? t("app.workflow.team.archived", { name }) : name,
  });
}

/** Who has the step the item is at. */
function holderText(
  t: TFunction,
  holder: NonNullable<ItemWorkflowOpenStep["holder"]>,
  names: Names,
): string {
  if (holder.userId !== null && holder.userId === names.viewerId) {
    return t("app.items.workflow.held.you");
  }
  const name =
    holder.userId === null
      ? t("app.items.workflow.removed_account")
      : (names.people.get(holder.userId) ?? unnamed(t, holder.active));
  return t("app.items.workflow.held", { name: isolate(name) });
}

/** What somebody wrote, as they wrote it. */
function Note({ text }: { text: string }) {
  return (
    <p
      data-note
      className="border-s-2 ps-3 text-sm break-words whitespace-pre-line"
    >
      <bdi>{text}</bdi>
    </p>
  );
}

/** One move in words, and who it is about. */
function moveText(
  t: TFunction,
  move: WorkflowMoveEntry,
  steps: readonly ItemWorkflowStep[],
  names: Names,
): { who: string; what: string } {
  const place = placeOf(t, steps, move.position);
  const step = steps.find((one) => one.position === move.position);
  const person = (id: string | null) =>
    id === null
      ? t("app.items.workflow.removed_account")
      : id === names.viewerId
        ? t("app.items.history.you")
        : (names.people.get(id) ?? t("app.items.history.member"));
  switch (move.action) {
    case "passed":
      return {
        who: t("app.items.workflow"),
        what: t("app.items.workflow.moved.passed", place),
      };
    case "assigned":
      // The workflow itself gave it, or an account that is gone since.
      if (move.actorId === null) {
        return {
          who: person(move.userId),
          what: t("app.items.workflow.moved.given", place),
        };
      }
      return {
        who: person(move.actorId),
        what:
          move.userId !== null && move.userId === names.viewerId
            ? t("app.items.workflow.moved.assigned.you", place)
            : t("app.items.workflow.moved.assigned", {
                ...place,
                person: isolate(person(move.userId)),
              }),
      };
    case "finished": {
      const outcome = move.outcome ?? "";
      if (step?.type === APPROVE || step?.type === CREATE) {
        return {
          who: person(move.actorId),
          what: t(`app.items.workflow.moved.${outcome}`, place),
        };
      }
      return {
        who: person(move.actorId),
        what: t("app.items.workflow.moved.finished", {
          ...place,
          outcome: isolate(step ? outcomeName(t, step, outcome) : outcome),
        }),
      };
    }
    default:
      return {
        who: person(move.actorId),
        what: t(`app.items.workflow.moved.${move.action}`, place),
      };
  }
}

/** Each move with who, when and the note, newest first. */
function Moves(props: {
  data: ItemWorkflowData;
  names: Names;
  onMore: (cursor: string) => Promise<WorkflowMovePage>;
}) {
  const { t } = useTranslation();
  const locale = useLocale();
  const { run, moves } = props.data;
  const [failure, setFailure] = useState<unknown>(null);
  const older = useMorePages(moves, moves.nextCursor, props.onMore, setFailure);
  const entries = [
    ...moves.entries,
    ...older.pages.flatMap((page) => page.entries),
  ];
  if (entries.length === 0) return null;
  return (
    <div className="flex flex-col gap-1">
      <h3 className="ps-1 text-sm font-medium text-muted-foreground">
        {t("app.items.workflow.moves")}
      </h3>
      <ol data-workflow-moves className="flex flex-col">
        {entries.map((move) => {
          const { who, what } = moveText(t, move, run.steps, props.names);
          return (
            <li
              key={move.id}
              className="flex flex-col gap-1 border-be py-3 last:border-be-0"
            >
              <span className="text-sm">
                <bdi className="font-medium">{who}</bdi>
                <span className="text-muted-foreground">
                  {t("app.items.list.separator")}
                  {formatMoment(locale, move.at)}
                </span>
              </span>
              <span className="text-sm break-words text-muted-foreground">
                {what}
              </span>
              {move.note === null ? null : <Note text={move.note} />}
            </li>
          );
        })}
      </ol>
      {failure ? <Failure>{errorMessage(t, failure)}</Failure> : null}
      {older.cursor ? (
        <div>
          <Button
            variant="secondary"
            disabled={older.loading}
            aria-busy={older.loading}
            onClick={() => {
              setFailure(null);
              older.more();
            }}
          >
            {t(older.loading ? "app.loading" : "app.items.workflow.moves.more")}
          </Button>
        </div>
      ) : null}
    </div>
  );
}

/** What the dialog is about: the step as it was when it was opened. */
type Asked = { stepId: string; position: number } & (
  | { what: "assign"; people: readonly string[] }
  | { what: "finish"; outcome: string; needsNote: boolean }
);

/** What finishing a step with an outcome does to the item. */
function consequence(
  t: TFunction,
  steps: readonly ItemWorkflowStep[],
  step: ItemWorkflowStep,
  outcome: string,
): string {
  if (step.type === APPROVE && outcome !== "approve") {
    return t(
      `app.items.workflow.ask.${outcome}`,
      placeOf(t, steps, step.returnTo ?? 1),
    );
  }
  return t(
    step.position === steps.length
      ? "app.items.workflow.ask.last"
      : "app.items.workflow.ask.next",
  );
}

/** The dialog that names who does a step, or finishes it with a note. */
function AskDialog(props: {
  asked: Asked;
  run: Run;
  names: Names;
  busy: boolean;
  failure: unknown;
  onAssign: (stepId: string, userId: string) => void;
  onFinish: (stepId: string, outcome: string, note: string) => void;
}) {
  const { t } = useTranslation();
  const id = useId();
  const { asked, run, names, busy, failure } = props;
  const [chosen, setChosen] = useState(NONE);
  const [note, setNote] = useState("");
  const [missing, setMissing] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);
  const step = run.steps.find((one) => one.position === asked.position);
  if (!step) return null;
  const finishing = asked.what === "finish";
  const missingText = t(
    finishing
      ? "app.error.workflow.note_required"
      : "app.items.workflow.assign.missing",
  );
  return (
    <form
      noValidate
      className="flex min-inline-0 flex-col gap-6"
      onSubmit={(event) => {
        event.preventDefault();
        if (finishing) {
          const written = note.trim();
          if (asked.needsNote && written === "") {
            setMissing(true);
            field.current?.focus();
            return;
          }
          props.onFinish(asked.stepId, asked.outcome, written);
        } else if (chosen === NONE) {
          setMissing(true);
        } else {
          props.onAssign(asked.stepId, chosen);
        }
      }}
    >
      <DialogHeader>
        <DialogTitle>
          {finishing
            ? outcomeName(t, step, asked.outcome)
            : t("app.items.workflow.assign")}
        </DialogTitle>
        <DialogDescription>
          {finishing
            ? consequence(t, run.steps, step, asked.outcome)
            : t(
                "app.items.workflow.assign.description",
                placeOf(t, run.steps, asked.position),
              )}
        </DialogDescription>
      </DialogHeader>
      {failure ? <Failure>{errorMessage(t, failure)}</Failure> : null}
      <div className="flex min-inline-0 flex-col gap-2">
        {finishing ? (
          <>
            <label htmlFor={id} className="ps-4 text-sm font-medium">
              {t(
                asked.needsNote
                  ? "app.items.workflow.note"
                  : "app.items.workflow.note.optional",
              )}
            </label>
            <Textarea
              ref={field}
              id={id}
              autoFocus
              value={note}
              {...autoDirection(note)}
              maxLength={WORKFLOW_NOTE_MAX}
              readOnly={busy}
              aria-required={asked.needsNote}
              {...(missing
                ? { "aria-invalid": true, "aria-describedby": `${id}-missing` }
                : {})}
              onChange={(event) => {
                setNote(event.currentTarget.value);
                setMissing(false);
              }}
            />
          </>
        ) : (
          <div>
            <Choice
              label={t("app.workflow.person")}
              placeholder={t("app.workflow.choose")}
              hook="assignee"
              value={chosen}
              disabled={busy}
              invalid={missing}
              describedBy={missing ? `${id}-missing` : undefined}
              options={asked.people
                .map((userId) => ({
                  value: userId,
                  label:
                    names.people.get(userId) ?? t("app.items.history.member"),
                }))
                .sort((a, b) => a.label.localeCompare(b.label))}
              onChange={(value) => {
                setChosen(value);
                setMissing(false);
              }}
            />
          </div>
        )}
        {missing ? (
          <p
            id={`${id}-missing`}
            role="alert"
            className="ps-4 text-sm text-destructive"
          >
            {missingText}
          </p>
        ) : null}
      </div>
      <DialogFooter>
        <DialogClose
          disabled={busy}
          render={<Button type="button" variant="secondary" />}
        >
          {t("app.items.cancel")}
        </DialogClose>
        <Button
          type="submit"
          variant={
            finishing && step.type === APPROVE && asked.outcome === "reject"
              ? "destructive"
              : "default"
          }
          disabled={busy}
          aria-busy={busy}
        >
          {finishing
            ? outcomeName(t, step, asked.outcome)
            : t("app.items.workflow.assign.submit")}
        </Button>
      </DialogFooter>
    </form>
  );
}

/** The step the item is at: who has it, why it waits, and what can be done. */
function OpenStep(props: {
  step: ItemWorkflowStep;
  open: ItemWorkflowOpenStep;
  names: Names;
  busy: boolean;
  onClaim: () => void;
  onRelease: () => void;
  /** Opens the dialog, from the button that was pressed. */
  onAsk: (asked: Asked, from: HTMLElement) => void;
}) {
  const { t } = useTranslation();
  const { step, open, names, busy } = props;
  const { claim, release, assign, finish } = open.actions;
  const at = { stepId: open.id, position: open.position };
  const others = (assign ?? []).filter(
    (userId) => !(open.holder?.active && open.holder.userId === userId),
  );
  return (
    <>
      {open.holder ? (
        <p data-holder className="text-sm break-words">
          {holderText(t, open.holder, names)}
        </p>
      ) : null}
      {open.waits ? (
        <p data-waits={open.waits} className="text-sm break-words">
          {t(`app.items.workflow.waits.${open.waits}`)}
        </p>
      ) : null}
      {assign?.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          {t("app.items.workflow.assign.nobody")}
        </p>
      ) : null}
      {claim || release || others.length > 0 || finish.length > 0 ? (
        <div data-workflow-actions className="flex flex-wrap gap-2 pbs-1">
          {claim ? (
            <Button disabled={busy} data-claim onClick={props.onClaim}>
              {t("app.items.workflow.claim")}
            </Button>
          ) : null}
          {finish.map(({ outcome, needsNote }, index) => (
            <Button
              key={outcome}
              variant={index === 0 ? "default" : "secondary"}
              disabled={busy}
              data-outcome={outcome}
              onClick={({ currentTarget }) =>
                props.onAsk(
                  { ...at, what: "finish", outcome, needsNote },
                  currentTarget,
                )
              }
            >
              {outcomeName(t, step, outcome)}
            </Button>
          ))}
          {others.length > 0 ? (
            <Button
              variant="secondary"
              disabled={busy}
              data-assign
              onClick={({ currentTarget }) =>
                props.onAsk(
                  { ...at, what: "assign", people: others },
                  currentTarget,
                )
              }
            >
              {t(
                open.holder
                  ? "app.items.workflow.assign.other"
                  : "app.items.workflow.assign",
              )}
            </Button>
          ) : null}
          {release ? (
            <Button
              variant="secondary"
              disabled={busy}
              data-release
              onClick={props.onRelease}
            >
              {t("app.items.workflow.release")}
            </Button>
          ) : null}
        </div>
      ) : null}
    </>
  );
}

/** A refusal that says the page shows a step as it no longer is. */
const outdated = (error: unknown) =>
  error instanceof ApiError && [403, 404, 409].includes(error.status);

/** The section of the item page. */
export function ItemWorkflow(props: {
  itemId: string;
  data: ItemWorkflowData;
  people: ReadonlyMap<string, string>;
  viewerId: string | undefined;
  api: Api;
  /** Reads the page again, after a change or when it was out of date. */
  onChanged: () => Promise<void>;
}) {
  const { t } = useTranslation();
  const locale = useLocale();
  const { itemId, api, data } = props;
  const { run } = data;
  const names: Names = { people: props.people, viewerId: props.viewerId };
  // What the dialog shows stays there while it closes; `turn` starts a fresh
  // one each time.
  const [asked, setAsked] = useState<{ of: Asked; turn: number } | null>(null);
  const [asking, setAsking] = useState(false);
  const [failure, setFailure] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  // Where the item is now. The button that was pressed is gone after a
  // change, and disabled during one, so the keyboard goes on from here.
  const here = useRef<HTMLElement>(null);
  const opener = useRef<HTMLElement>(null);
  const moved = useRef(false);
  useEffect(() => {
    if (!moved.current || asking || busy) return;
    moved.current = false;
    here.current?.focus();
  }, [data, asking, busy]);

  const change = async (request: () => Promise<unknown>) => {
    setFailure(null);
    setBusy(true);
    moved.current = true;
    try {
      await request();
      await props.onChanged();
      setAsking(false);
    } catch (error) {
      setFailure(error);
      if (outdated(error)) await props.onChanged().catch(() => {});
    } finally {
      setBusy(false);
    }
  };
  const ask = (next: Asked, from: HTMLElement) => {
    opener.current = from;
    setFailure(null);
    setAsked((last) => ({ of: next, turn: (last?.turn ?? 0) + 1 }));
    setAsking(true);
  };
  const params = (stepId: string) => ({ itemId, stepId });

  const state = (position: number) =>
    position < run.position || run.state === "done"
      ? "done"
      : position === run.position
        ? "here"
        : "ahead";
  const hereProps = {
    ref: (element: HTMLElement | null) => {
      here.current = element;
    },
    tabIndex: -1,
    "data-workflow-here": "",
  };

  return (
    <section
      data-workflow={run.state}
      aria-label={t("app.items.workflow")}
      className="flex flex-col gap-3"
    >
      <h2 className="text-base font-semibold">{t("app.items.workflow")}</h2>
      {run.end ? (
        <Card>
          <div className="flex flex-col gap-2">
            <p {...hereProps} className="text-sm font-medium">
              {t(`app.items.workflow.ended.${run.state}`)}
            </p>
            <p data-ended-by className="text-sm text-muted-foreground">
              <bdi>
                {run.end.userId === null
                  ? t("app.items.workflow.removed_account")
                  : run.end.userId === names.viewerId
                    ? t("app.items.history.you")
                    : (names.people.get(run.end.userId) ??
                      t("app.items.history.member"))}
              </bdi>
              {t("app.items.list.separator")}
              {formatMoment(locale, run.end.at)}
            </p>
            {run.end.note === null ? null : <Note text={run.end.note} />}
          </div>
        </Card>
      ) : null}
      {failure && !asking ? (
        <Failure>{errorMessage(t, failure)}</Failure>
      ) : null}
      <ol className="flex flex-col">
        {run.steps.map((step) => {
          const { position } = step;
          const at = state(position);
          const current = run.state === "running" && at === "here";
          const open = current ? run.step : null;
          const name = <bdi>{nameOf(t, step)}</bdi>;
          return (
            <li
              key={position}
              data-workflow-step={position}
              {...(current ? { "aria-current": "step" as const } : {})}
              className="flex gap-3 border-be py-3 last:border-be-0"
            >
              <span
                aria-hidden="true"
                className="flex block-6 inline-6 shrink-0 items-center justify-center rounded-full bg-well text-xs font-medium"
              >
                {at === "done" ? (
                  <CheckIcon className="block-3.5 inline-3.5" />
                ) : (
                  position
                )}
              </span>
              <div className="flex min-inline-0 flex-1 flex-col gap-1">
                <div
                  {...(current ? hereProps : {})}
                  className="flex flex-wrap items-center gap-2 text-sm font-semibold"
                >
                  <span className="sr-only">
                    {t("app.items.workflow.step.number", { number: position })}
                  </span>
                  <StepTitle page={step.page}>{name}</StepTitle>
                  {current ? (
                    <Badge variant="accent">
                      {t("app.items.workflow.now")}
                    </Badge>
                  ) : run.state === "rejected" && at === "here" ? (
                    <Badge>{t("app.items.workflow.rejected")}</Badge>
                  ) : at === "done" ? (
                    <span className="sr-only">
                      {t("app.items.workflow.step.done")}
                    </span>
                  ) : null}
                </div>
                <p className="text-sm break-words text-muted-foreground">
                  {performerText(t, step, names)}
                </p>
                {open ? (
                  <OpenStep
                    step={step}
                    open={open}
                    names={names}
                    busy={busy}
                    onClaim={() =>
                      void change(() =>
                        api(workflowRunRoutes.claimWorkflowStep, {
                          params: params(open.id),
                        }),
                      )
                    }
                    onRelease={() =>
                      void change(() =>
                        api(workflowRunRoutes.releaseWorkflowStep, {
                          params: params(open.id),
                        }),
                      )
                    }
                    onAsk={ask}
                  />
                ) : null}
              </div>
            </li>
          );
        })}
      </ol>
      <Moves
        data={data}
        names={names}
        onMore={(cursor) =>
          api(workflowRunRoutes.listItemWorkflowHistory, {
            params: { itemId },
            query: { cursor },
          })
        }
      />
      <Dialog
        open={asking}
        onOpenChange={(next) => {
          if (next || busy) return;
          setFailure(null);
          setAsking(false);
        }}
      >
        <DialogContent
          finalFocus={() =>
            opener.current?.isConnected ? opener.current : false
          }
        >
          {asked ? (
            <AskDialog
              key={asked.turn}
              asked={asked.of}
              run={run}
              names={names}
              busy={busy}
              failure={failure}
              onAssign={(stepId, userId) =>
                void change(() =>
                  api(workflowRunRoutes.assignWorkflowStep, {
                    params: params(stepId),
                    body: { userId },
                  }),
                )
              }
              onFinish={(stepId, outcome, note) =>
                void change(() =>
                  api(workflowRunRoutes.finishWorkflowStep, {
                    params: params(stepId),
                    body: { outcome, ...(note ? { note } : {}) },
                  }),
                )
              }
            />
          ) : null}
        </DialogContent>
      </Dialog>
    </section>
  );
}

/** A step's name, which leads to its module's page where it has one. */
function StepTitle(props: { page: string | null; children: ReactNode }) {
  if (props.page === null) {
    return <span className="min-inline-0 break-words">{props.children}</span>;
  }
  return (
    <Link
      to={props.page as never}
      className="min-inline-0 break-words underline underline-offset-4"
    >
      {props.children}
    </Link>
  );
}
