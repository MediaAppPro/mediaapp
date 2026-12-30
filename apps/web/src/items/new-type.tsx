// The type of a new item, wherever one is made, and what that means for a
// workflow (#173): the choice of starting it when it is optional, a line
// that says so when it is required, and the refusal of a person whom its
// "create" step does not allow.
import {
  type ItemInput,
  type ItemListEntry,
  WORKFLOW_ERRORS,
  type WorkflowMode,
  itemRoutes,
} from "@mediaapp/shared";
import { Button, Switch } from "@mediaapp/ui";
import { useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { type Api, ApiError } from "../api.ts";
import { errorMessage } from "../explain.ts";
import { Choice, NONE } from "./choice.tsx";
import { entryName, offered } from "./data.ts";

/** What the request says of the type; empty without one. */
export type NewTypeInput = Pick<ItemInput, "typeId" | "startWorkflow">;

/** How a form asks whether a new item of a type starts a workflow. */
export interface AskWorkflow {
  /** The workspace the answers are for: a new item's home. */
  workspaceId: string | undefined;
  ask: (typeId: string) => Promise<WorkflowMode>;
}

/** Asks the server, for an item in `programmeId` where there is one. */
export const askWorkflow = (
  api: Api,
  workspaceId: string | undefined,
  programmeId?: string,
): AskWorkflow => ({
  workspaceId,
  ask: async (typeId) => {
    const { mode } = await api(itemRoutes.getNewItemWorkflow, {
      query: { typeId, ...(programmeId ? { programmeId } : {}) },
    });
    return mode;
  },
});

/** Whether an item was refused for its type, which is said at that field. */
export const refusesType = (error: unknown): error is ApiError =>
  error instanceof ApiError && error.code === WORKFLOW_ERRORS.createNotAllowed;

export interface NewType {
  /** The type chosen, or `NONE`. */
  typeId: string;
  /** What a new item of it does; undefined until the server has said. */
  mode: WorkflowMode | undefined;
  /** The server could not be asked. */
  failed: boolean;
  /** Whether to start an optional workflow. */
  start: boolean;
  refusal: ApiError | null;
  /** Whether the item can be sent: what its type means is on the page. */
  ready: boolean;
  input: NewTypeInput;
  choose: (typeId: string) => void;
  askAgain: () => void;
  setStart: (start: boolean) => void;
  /** Keeps a refusal that is about the type; clears the last with null. */
  refuse: (error: unknown) => void;
  reset: () => void;
}

/** What is chosen, and what the server said of it, in one workspace. */
interface Chosen extends Pick<
  NewType,
  "typeId" | "mode" | "failed" | "start" | "refusal"
> {
  workspaceId: string | undefined;
}

/** The type of a new item in a form, and what the server says of it. */
export function useNewType({ workspaceId, ask }: AskWorkflow): NewType {
  const choice = (typeId: string): Chosen => ({
    workspaceId,
    typeId,
    mode: undefined,
    failed: false,
    start: false,
    refusal: null,
  });
  const [kept, setKept] = useState(() => choice(NONE));
  // Switching workspace keeps the page: what was chosen and answered for
  // another workspace no longer holds, and the type is chosen again.
  const current = kept.workspaceId === workspaceId ? kept : choice(NONE);
  const { typeId, mode, failed, start, refusal } = current;
  // Counts the questions: an answer to an earlier one is dropped.
  const question = useRef(0);
  const choose = (next: string) => {
    const asked = ++question.current;
    setKept(choice(next));
    if (next === NONE) return;
    const answered = (answer: Partial<Chosen>) => {
      if (question.current === asked) {
        setKept((before) => ({ ...before, ...answer }));
      }
    };
    ask(next).then(
      (answer) => answered({ mode: answer }),
      () => answered({ failed: true }),
    );
  };
  return {
    typeId,
    mode,
    failed,
    start,
    refusal,
    ready: typeId === NONE || mode !== undefined,
    input:
      typeId === NONE
        ? {}
        : {
            typeId,
            ...(mode === "optional" && start ? { startWorkflow: true } : {}),
          },
    choose,
    askAgain: () => choose(typeId),
    setStart: (next) => setKept({ ...current, start: next, refusal: null }),
    refuse: (error) =>
      setKept((before) => ({
        ...before,
        refusal: refusesType(error) ? error : null,
      })),
    reset: () => choose(NONE),
  };
}

/** The field: the type, and below it what it means for a workflow. */
export function NewTypeField(props: {
  types: readonly ItemListEntry[];
  type: NewType;
  disabled?: boolean;
}) {
  const { t } = useTranslation();
  const { type, disabled = false } = props;
  const types = offered(props.types);
  const id = useId();
  if (types.length === 0) return null;
  const required = type.mode === "required";
  const described = [
    ...(required ? [`${id}-required`] : []),
    ...(type.refusal ? [`${id}-refusal`] : []),
  ].join(" ");
  return (
    <div className="flex min-inline-0 flex-col items-start gap-2" data-new-type>
      <Choice
        label={t("app.items.type")}
        none={t("app.items.none")}
        value={type.typeId}
        disabled={disabled}
        invalid={type.refusal !== null}
        describedBy={described || undefined}
        hook="new-type"
        options={types.map((entry) => ({
          value: entry.id,
          label: entryName(t, "type", entry),
        }))}
        onChange={type.choose}
      />
      {type.mode === "optional" ? (
        <div className="flex items-center gap-3 ps-4">
          <Switch
            aria-labelledby={`${id}-start`}
            checked={type.start}
            disabled={disabled}
            onCheckedChange={type.setStart}
          />
          <span id={`${id}-start`} className="text-sm">
            {t("app.items.type.workflow.start")}
          </span>
        </div>
      ) : null}
      {/* Said when it appears: it follows from the choice above it. */}
      <p
        id={`${id}-required`}
        role="status"
        className="ps-4 text-sm text-muted-foreground empty:hidden"
      >
        {required ? t("app.items.type.workflow.required") : null}
      </p>
      {type.failed ? (
        <div className="flex flex-wrap items-center gap-2 ps-4">
          <p role="alert" className="text-sm text-destructive">
            {t("app.items.type.workflow.failed")}
          </p>
          <Button type="button" variant="secondary" onClick={type.askAgain}>
            {t("app.retry")}
          </Button>
        </div>
      ) : null}
      {type.refusal ? (
        <p
          id={`${id}-refusal`}
          role="alert"
          className="ps-4 text-sm text-destructive"
        >
          {errorMessage(t, type.refusal)}
          {type.start ? ` ${t("app.items.type.workflow.without")}` : null}
        </p>
      ) : null}
    </div>
  );
}
