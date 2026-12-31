// The workflow of an item, on its page (#173): its steps in order, the one
// the item is at with who has it and why it waits, what the person may do
// about it, how it ended, and its history. The server says what is allowed;
// nothing is decided here.
import {
  type ItemWorkflow as Run,
  type ItemWorkflowOpenStep,
  type ItemWorkflowStep,
  WORKFLOW_NOTE_MAX,
  type WorkflowExceptionInput,
  type WorkflowExceptionKind,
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
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  Textarea,
  useLocale,
} from "@mediaapp/ui";
import { Link } from "@tanstack/react-router";
import type { TFunction } from "i18next";
import { CheckIcon, ChevronDownIcon, MinusIcon } from "lucide-react";
import {
  type ReactNode,
  type RefObject,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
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

/** The outcomes of its own steps are messages of the app. */
const CORE = "core";

/** What the people of a workflow are named from. */
interface Names {
  people: ReadonlyMap<string, string>;
  viewerId: string | undefined;
}

/**
 * A step's name: its own, or its type's, or the bare type while its module is
 * off.
 */
function nameOf(
  t: TFunction,
  { ownName, type, moduleId, name }: ItemWorkflowStep,
) {
  return ownName ?? (name === null ? type : stepText(t, { moduleId, name }));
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
  if (step.moduleId === CORE) {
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

/** What somebody, a workflow or a step's module wrote, as it was written. */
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

/** The moves that are a manager's exceptions. */
const EXCEPTIONAL: ReadonlySet<WorkflowMoveEntry["action"]> = new Set([
  "reassigned",
  "skipped",
  "moved_back",
  "lifted",
  "cancelled",
]);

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
  /** Who did a step, or could not: a person, or the system. */
  const doer = move.system
    ? t("app.items.workflow.system")
    : person(move.actorId);
  const goal = placeOf(t, steps, move.to ?? move.position);
  const places = { ...place, toNumber: goal.number, toName: goal.name };
  switch (move.action) {
    case "reassigned":
      return {
        who: person(move.actorId),
        what: t(
          move.fromUserId === null
            ? "app.items.workflow.moved.reassigned"
            : "app.items.workflow.moved.reassigned.from",
          {
            ...place,
            person: isolate(person(move.userId)),
            from: isolate(person(move.fromUserId)),
          },
        ),
      };
    case "skipped":
      return {
        who: person(move.actorId),
        what: t(
          move.to === null
            ? "app.items.workflow.moved.skipped.last"
            : "app.items.workflow.moved.skipped",
          places,
        ),
      };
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
      if (step?.moduleId === CORE) {
        return {
          who: doer,
          what: t(`app.items.workflow.moved.${outcome}`, place),
        };
      }
      return {
        who: doer,
        what: t("app.items.workflow.moved.finished", {
          ...place,
          outcome: isolate(step ? outcomeName(t, step, outcome) : outcome),
        }),
      };
    }
    case "failed":
      return { who: doer, what: t("app.items.workflow.moved.failed", place) };
    default:
      return {
        who: person(move.actorId),
        what: t(`app.items.workflow.moved.${move.action}`, places),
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
                {EXCEPTIONAL.has(move.action) ? (
                  <>
                    {" "}
                    <Badge data-exception>
                      {t("app.items.workflow.exception")}
                    </Badge>
                  </>
                ) : null}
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
  | { what: "exception"; kind: WorkflowExceptionKind }
);

/** Which step is finished with an outcome, and what that does to the item. */
function consequence(
  t: TFunction,
  steps: readonly ItemWorkflowStep[],
  step: ItemWorkflowStep,
  outcome: string,
): string {
  const what =
    step.type === APPROVE && outcome !== "approve"
      ? t(
          `app.items.workflow.ask.${outcome}`,
          placeOf(t, steps, step.returnTo ?? 1),
        )
      : t(
          step.position === steps.length
            ? "app.items.workflow.ask.last"
            : "app.items.workflow.ask.next",
        );
  return t("app.items.workflow.ask", {
    ...placeOf(t, steps, step.position),
    what,
  });
}

/** What a dialog of the workflow is made of, whatever it asks. */
function AskForm(props: {
  title: string;
  /** What happens to the item. */
  description: string;
  failure: unknown;
  busy: boolean;
  submit: string;
  /** What closes it without a change. */
  close: string;
  destructive: boolean;
  onSubmit: () => void;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  return (
    <form
      noValidate
      className="flex min-inline-0 flex-col gap-6"
      onSubmit={(event) => {
        event.preventDefault();
        props.onSubmit();
      }}
    >
      <DialogHeader>
        <DialogTitle>{props.title}</DialogTitle>
        <DialogDescription>{props.description}</DialogDescription>
      </DialogHeader>
      {props.failure ? (
        <Failure>{errorMessage(t, props.failure)}</Failure>
      ) : null}
      {props.children}
      <DialogFooter>
        <DialogClose
          disabled={props.busy}
          render={<Button type="button" variant="secondary" />}
        >
          {props.close}
        </DialogClose>
        <Button
          type="submit"
          variant={props.destructive ? "destructive" : "default"}
          disabled={props.busy}
          aria-busy={props.busy}
        >
          {props.submit}
        </Button>
      </DialogFooter>
    </form>
  );
}

/** What is missing in a field, under it. */
function Missing({ id, children }: { id: string; children: ReactNode }) {
  return (
    <p id={id} role="alert" className="ps-4 text-sm text-destructive">
      {children}
    </p>
  );
}

/** Where a note or a reason is written. */
function NoteField(props: {
  label: string;
  value: string;
  required: boolean;
  missing: boolean;
  busy: boolean;
  autoFocus: boolean;
  field: RefObject<HTMLTextAreaElement | null>;
  onChange: (value: string) => void;
}) {
  const { t } = useTranslation();
  const id = useId();
  return (
    <div className="flex min-inline-0 flex-col gap-2">
      <label htmlFor={id} className="ps-4 text-sm font-medium">
        {props.label}
      </label>
      <Textarea
        ref={props.field}
        id={id}
        autoFocus={props.autoFocus}
        value={props.value}
        {...autoDirection(props.value)}
        maxLength={WORKFLOW_NOTE_MAX}
        readOnly={props.busy}
        aria-required={props.required}
        {...(props.missing
          ? { "aria-invalid": true, "aria-describedby": `${id}-missing` }
          : {})}
        onChange={(event) => props.onChange(event.currentTarget.value)}
      />
      {props.missing ? (
        <Missing id={`${id}-missing`}>
          {t("app.error.workflow.note_required")}
        </Missing>
      ) : null}
    </div>
  );
}

/** The choice of a person or a step. */
function PickField(props: {
  what: "person" | "step";
  value: string;
  options: { value: string; label: string }[];
  missing: boolean;
  busy: boolean;
  onChange: (value: string) => void;
}) {
  const { t } = useTranslation();
  const id = useId();
  const person = props.what === "person";
  return (
    <div className="flex min-inline-0 flex-col gap-2">
      <div>
        <Choice
          label={t(
            person
              ? "app.workflow.person"
              : "app.items.workflow.exception.step",
          )}
          placeholder={t("app.workflow.choose")}
          hook={person ? "assignee" : "step"}
          value={props.value}
          disabled={props.busy}
          invalid={props.missing}
          describedBy={props.missing ? `${id}-missing` : undefined}
          options={props.options}
          onChange={props.onChange}
        />
      </div>
      {props.missing ? (
        <Missing id={`${id}-missing`}>
          {t(
            person
              ? "app.items.workflow.assign.missing"
              : "app.items.workflow.exception.step.missing",
          )}
        </Missing>
      ) : null}
    </div>
  );
}

/** People to choose from, by name. */
const personOptions = (
  t: TFunction,
  { people }: Names,
  userIds: readonly string[],
) =>
  userIds
    .map((userId) => ({
      value: userId,
      label: people.get(userId) ?? t("app.items.history.member"),
    }))
    .sort((a, b) => a.label.localeCompare(b.label));

/** Whom an exception can give the step to: anyone but the one who has it. */
const givable = ({ people }: Names, open: ItemWorkflowOpenStep | null) =>
  [...people.keys()].filter(
    (userId) => !(open?.holder?.active && open.holder.userId === userId),
  );

interface DialogProps {
  run: Run;
  names: Names;
  busy: boolean;
  failure: unknown;
}

/** The dialog that names who does a step, or finishes it with a note. */
function AskDialog(
  props: DialogProps & {
    asked: Exclude<Asked, { what: "exception" }>;
    onAssign: (stepId: string, userId: string) => void;
    onFinish: (stepId: string, outcome: string, note: string) => void;
  },
) {
  const { t } = useTranslation();
  const { asked, run, names, busy, failure } = props;
  const [chosen, setChosen] = useState(NONE);
  const [note, setNote] = useState("");
  const [missing, setMissing] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);
  const step = run.steps.find((one) => one.position === asked.position);
  if (!step) return null;
  if (asked.what === "assign") {
    return (
      <AskForm
        title={t("app.items.workflow.assign")}
        description={t(
          "app.items.workflow.assign.description",
          placeOf(t, run.steps, asked.position),
        )}
        failure={failure}
        busy={busy}
        submit={t("app.items.workflow.assign.submit")}
        close={t("app.items.cancel")}
        destructive={false}
        onSubmit={() => {
          if (chosen === NONE) setMissing(true);
          else props.onAssign(asked.stepId, chosen);
        }}
      >
        <PickField
          what="person"
          value={chosen}
          options={personOptions(t, names, asked.people)}
          missing={missing}
          busy={busy}
          onChange={(value) => {
            setChosen(value);
            setMissing(false);
          }}
        />
      </AskForm>
    );
  }
  const name = outcomeName(t, step, asked.outcome);
  return (
    <AskForm
      title={name}
      description={consequence(t, run.steps, step, asked.outcome)}
      failure={failure}
      busy={busy}
      submit={name}
      close={t("app.items.cancel")}
      destructive={step.type === APPROVE && asked.outcome === "reject"}
      onSubmit={() => {
        const written = note.trim();
        if (asked.needsNote && written === "") {
          setMissing(true);
          field.current?.focus();
          return;
        }
        props.onFinish(asked.stepId, asked.outcome, written);
      }}
    >
      <NoteField
        label={t(
          asked.needsNote
            ? "app.items.workflow.note"
            : "app.items.workflow.note.optional",
        )}
        value={note}
        required={asked.needsNote}
        missing={missing}
        busy={busy}
        autoFocus
        field={field}
        onChange={(value) => {
          setNote(value);
          setMissing(false);
        }}
      />
    </AskForm>
  );
}

/** The dialog of a manager's exception: what it does to the item, and why. */
function ExceptionDialog(
  props: DialogProps & {
    asked: Extract<Asked, { what: "exception" }>;
    onExcept: (stepId: string, exception: WorkflowExceptionInput) => void;
  },
) {
  const { t } = useTranslation();
  const { asked, run, names, busy, failure } = props;
  const { kind, position, stepId } = asked;
  const [chosen, setChosen] = useState(NONE);
  const [reason, setReason] = useState("");
  const [tried, setTried] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);
  const picks =
    kind === "give"
      ? "person"
      : kind === "back" || kind === "lift"
        ? "step"
        : null;
  const written = reason.trim();
  const last = kind === "skip" && position === run.steps.length;
  return (
    <AskForm
      title={t(`app.items.workflow.exception.${kind}`)}
      description={t(
        `app.items.workflow.exception.${kind}.${last ? "last" : "what"}`,
        placeOf(t, run.steps, position),
      )}
      failure={failure}
      busy={busy}
      submit={t(
        kind === "give"
          ? "app.items.workflow.assign.submit"
          : `app.items.workflow.exception.${kind}`,
      )}
      close={t(
        // "Cancel" alone would not say which of the two it does.
        kind === "cancel"
          ? "app.items.workflow.exception.keep"
          : "app.items.cancel",
      )}
      destructive={kind === "cancel"}
      onSubmit={() => {
        setTried(true);
        if (picks !== null && chosen === NONE) return;
        if (written === "") {
          field.current?.focus();
          return;
        }
        props.onExcept(
          stepId,
          kind === "give"
            ? { kind, userId: chosen, reason: written }
            : kind === "back" || kind === "lift"
              ? { kind, to: Number(chosen), reason: written }
              : { kind, reason: written },
        );
      }}
    >
      {picks === null ? null : (
        <PickField
          what={picks}
          value={chosen}
          options={
            picks === "person"
              ? personOptions(t, names, givable(names, run.step))
              : run.steps
                  .filter((step) => kind === "lift" || step.position < position)
                  .map((step) => ({
                    value: String(step.position),
                    label: t(
                      "app.items.workflow.step.place",
                      placeOf(t, run.steps, step.position),
                    ),
                  }))
          }
          missing={tried && chosen === NONE}
          busy={busy}
          onChange={setChosen}
        />
      )}
      <NoteField
        label={t("app.items.workflow.note")}
        value={reason}
        required
        missing={tried && written === ""}
        busy={busy}
        // The dialog itself goes to its first field, once the menu that opened
        // it has given the focus back.
        autoFocus={false}
        field={field}
        onChange={setReason}
      />
    </AskForm>
  );
}

/** The menu of a manager's exceptions; each opens its dialog. */
function Exceptions(props: {
  kinds: readonly WorkflowExceptionKind[];
  busy: boolean;
  onAsk: (kind: WorkflowExceptionKind, from: HTMLElement | null) => void;
}) {
  const { t } = useTranslation();
  const trigger = useRef<HTMLButtonElement>(null);
  // The dialog opens once the menu is closed, so the two do not hold the
  // focus at the same time.
  const chosen = useRef<WorkflowExceptionKind>(null);
  return (
    <DropdownMenu
      onOpenChangeComplete={(open) => {
        const kind = chosen.current;
        chosen.current = null;
        if (!open && kind) props.onAsk(kind, trigger.current);
      }}
    >
      <DropdownMenuTrigger
        render={
          <Button
            ref={trigger}
            variant="secondary"
            disabled={props.busy}
            data-exceptions
          />
        }
      >
        {t("app.items.workflow.exceptions")}
        <ChevronDownIcon aria-hidden="true" />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        className="min-inline-56"
        aria-label={t("app.items.workflow.exceptions")}
      >
        {props.kinds.map((kind) => (
          <DropdownMenuItem
            key={kind}
            variant={kind === "cancel" ? "destructive" : "default"}
            data-exception-kind={kind}
            onClick={() => {
              chosen.current = kind;
            }}
          >
            {t(`app.items.workflow.exception.${kind}`)}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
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
  onAgain: () => void;
  /** Opens the dialog, from the button that was pressed. */
  onAsk: (asked: Asked, from: HTMLElement) => void;
}) {
  const { t } = useTranslation();
  const { step, open, names, busy } = props;
  const { claim, release, assign, finish, again } = open.actions;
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
      ) : step.performer === null ? (
        <p data-working className="text-sm break-words">
          {t("app.items.workflow.working")}
        </p>
      ) : null}
      {open.failure === null ? null : open.failure.note === null ? (
        <p className="text-sm text-muted-foreground">
          {t("app.items.workflow.failure.none")}
        </p>
      ) : (
        <Note text={open.failure.note} />
      )}
      {open.instructions === null ? null : (
        <div data-instructions className="flex flex-col gap-1">
          <p className="text-sm font-medium">
            {t("app.items.workflow.instructions")}
          </p>
          <Note text={open.instructions} />
        </div>
      )}
      {assign?.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          {t("app.items.workflow.assign.nobody")}
        </p>
      ) : null}
      {claim || release || again || others.length > 0 || finish.length > 0 ? (
        <div data-workflow-actions className="flex flex-wrap gap-2 pbs-1">
          {again ? (
            <Button disabled={busy} data-again onClick={props.onAgain}>
              {t("app.items.workflow.again")}
            </Button>
          ) : null}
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
  const ask = (next: Asked, from: HTMLElement | null) => {
    opener.current = from;
    setFailure(null);
    setAsked((last) => ({ of: next, turn: (last?.turn ?? 0) + 1 }));
    setAsking(true);
  };
  const params = (stepId: string) => ({ itemId, stepId });

  // Names that did not load leave nobody to give the step to.
  const kinds = (run.exceptions?.kinds ?? []).filter(
    (kind) => kind !== "give" || givable(names, run.step).length > 0,
  );

  const state = ({ position, skipped }: ItemWorkflowStep) =>
    position < run.position || run.state === "done"
      ? skipped
        ? "skipped"
        : "done"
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
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-base font-semibold">{t("app.items.workflow")}</h2>
        {run.exceptions && kinds.length > 0 ? (
          <Exceptions
            kinds={kinds}
            busy={busy}
            onAsk={(kind, from) => {
              if (!run.exceptions) return;
              const { stepId } = run.exceptions;
              const { position } = run;
              ask({ what: "exception", kind, stepId, position }, from);
            }}
          />
        ) : null}
      </div>
      {run.end ? (
        <Card>
          <div className="flex flex-col gap-2">
            <p {...hereProps} className="text-sm font-medium">
              {t(`app.items.workflow.ended.${run.state}`)}
            </p>
            <p data-ended-by className="text-sm text-muted-foreground">
              <bdi>
                {run.end.system
                  ? t("app.items.workflow.system")
                  : run.end.userId === null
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
          const at = state(step);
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
                ) : at === "skipped" ? (
                  <MinusIcon className="block-3.5 inline-3.5" />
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
                    <>
                      <Badge variant="accent">
                        {t("app.items.workflow.now")}
                      </Badge>
                      {open?.failure ? (
                        <Badge data-failed>
                          {t("app.items.workflow.failed")}
                        </Badge>
                      ) : null}
                    </>
                  ) : run.state === "rejected" && at === "here" ? (
                    <Badge>{t("app.items.workflow.rejected")}</Badge>
                  ) : at === "skipped" ? (
                    <Badge>{t("app.items.workflow.step.skipped")}</Badge>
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
                    onAgain={() =>
                      void change(() =>
                        api(workflowRunRoutes.runWorkflowStepAgain, {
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
          {asked?.of.what === "exception" ? (
            <ExceptionDialog
              key={asked.turn}
              asked={asked.of}
              run={run}
              names={names}
              busy={busy}
              failure={failure}
              onExcept={(stepId, exception) =>
                void change(async () => {
                  await api(workflowRunRoutes.makeWorkflowException, {
                    params: params(stepId),
                    body: exception,
                  });
                  // The menu stays, but the item is elsewhere now: the
                  // keyboard goes on from there.
                  opener.current = null;
                })
              }
            />
          ) : asked ? (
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
