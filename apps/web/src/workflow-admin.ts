// Workflow definitions (#173) for those who hold `workflows.manage`: what
// the pages read, the draft a definition is while it is edited, and where on
// the page each thing the server refuses belongs. The server checks the
// whole definition; nothing is checked twice here.
import {
  type ItemListEntry,
  type Programme,
  type StepSettingField,
  type TeamSummary,
  type ValidationIssue,
  WORKFLOW_ERRORS,
  WORKFLOW_MODES,
  type Workflow,
  type WorkflowMode,
  type WorkflowPerformerInput,
  type WorkflowProblem,
  type WorkflowProblemCode,
  type WorkflowStep,
  type WorkflowStepInput,
  type WorkflowStepTypeInfo,
  type WorkflowSummary,
  type WorkflowTypeSetting,
  accountRoutes,
  itemTypeRoutes,
  workflowRoutes,
  workflowSettingRoutes,
} from "@mediaapp/shared";
import type { TFunction } from "i18next";
import { type Api, ApiError } from "./api.ts";
import { APP_NAMESPACE } from "./i18n.ts";
import { entryName, loadLists } from "./items/data.ts";
import { listTeams } from "./team-admin.ts";
import { isolate } from "./workspace-admin.ts";

/** The first step of every definition. */
export const CREATE = "core/create";
/** The only step that returns an item to an earlier one. */
export const APPROVE = "core/approve";

/** The lists a definition is named from. */
export interface WorkflowNames {
  types: ItemListEntry[];
  programmes: Programme[];
}

export interface WorkflowListData extends WorkflowNames {
  workflows: WorkflowSummary[];
}

/** Everything the page of one definition shows. */
export interface WorkflowPageData extends WorkflowListData {
  /** Null while it is a new one. */
  workflow: Workflow | null;
  stepTypes: WorkflowStepTypeInfo[];
  /** Every team, the archived ones too: a saved step may name one. */
  teams: TeamSummary[];
  /** Every member's name, by id. */
  people: ReadonlyMap<string, string>;
}

async function listWorkflows(api: Api): Promise<WorkflowSummary[]> {
  return (await api(workflowRoutes.listWorkflows)).workflows;
}

/**
 * The definitions as the item types are listed: a type's own first, then
 * those of its programmes by name.
 */
export async function loadWorkflowList(api: Api): Promise<WorkflowListData> {
  const [workflows, { types, programmes }] = await Promise.all([
    listWorkflows(api),
    loadLists(api),
  ]);
  const place = new Map(types.map(({ id }, index) => [id, index]));
  const names = new Map(programmes.map(({ id, name }) => [id, name]));
  const programme = (one: WorkflowSummary) =>
    one.programmeId === null ? "" : (names.get(one.programmeId) ?? "");
  return {
    types,
    programmes,
    workflows: workflows.sort(
      (a, b) =>
        (place.get(a.typeId) ?? 0) - (place.get(b.typeId) ?? 0) ||
        programme(a).localeCompare(programme(b)),
    ),
  };
}

export async function loadWorkflowPage(
  api: Api,
  workflowId?: string,
): Promise<WorkflowPageData> {
  const [workflow, list, { stepTypes }, teams, { members }] = await Promise.all(
    [
      workflowId === undefined
        ? null
        : api(workflowRoutes.getWorkflow, { params: { workflowId } }),
      loadWorkflowList(api),
      api(workflowRoutes.listWorkflowStepTypes),
      listTeams(api, "all"),
      api(accountRoutes.listMemberNames),
    ],
  );
  return {
    ...list,
    workflow,
    stepTypes,
    teams,
    people: new Map(members.map(({ userId, name }) => [userId, name])),
  };
}

/** A definition's name: its item type, and its programme if it has one. */
export function workflowName(
  t: TFunction,
  names: WorkflowNames,
  workflow: Pick<WorkflowSummary, "typeId" | "programmeId">,
): { type: string; programme: string | null } {
  return {
    type: entryName(
      t,
      "type",
      names.types.find(({ id }) => id === workflow.typeId),
    ),
    programme:
      names.programmes.find(({ id }) => id === workflow.programmeId)?.name ??
      null,
  };
}

/**
 * The messages of a step type: `name` is its own key, and each setting adds
 * `.settings.<setting>`, a choice's option one more part. A module without
 * the message shows the bare name.
 */
export function stepText(
  t: TFunction,
  stepType: Pick<WorkflowStepTypeInfo, "moduleId" | "name">,
  setting?: string,
  option?: string,
): string {
  const parts = [
    stepType.name,
    ...(setting === undefined ? [] : ["settings", setting]),
    ...(option === undefined ? [] : [option]),
  ];
  return t(parts.join("."), {
    ns: stepType.moduleId === "core" ? APP_NAMESPACE : stepType.moduleId,
    defaultValue: option ?? setting ?? stepType.name,
  });
}

/**
 * The message of an outcome of a module's step type: the type's own key and
 * `.outcomes.<outcome>`. Without the message, the bare outcome.
 */
export function outcomeText(
  t: TFunction,
  stepType: Pick<WorkflowStepTypeInfo, "moduleId" | "name">,
  outcome: string,
): string {
  return t(`${stepType.name}.outcomes.${outcome}`, {
    ns: stepType.moduleId,
    defaultValue: outcome,
  });
}

/**
 * A step's name: its own, or its type's, or the bare type while its module is
 * off. Its own is set apart from the text around it.
 */
export function stepName(
  t: TFunction,
  stepTypes: readonly WorkflowStepTypeInfo[],
  { name, type }: Pick<DraftStep, "name" | "type">,
): string {
  const own = name.trim();
  return own === "" ? typeName(t, stepTypes, type) : isolate(own);
}

/** The name of a step type, or the bare type while its module is off. */
export function typeName(
  t: TFunction,
  stepTypes: readonly WorkflowStepTypeInfo[],
  type: string,
): string {
  const found = stepTypes.find((one) => one.type === type);
  return found ? stepText(t, found) : type;
}

export type PerformerKind = WorkflowPerformerInput["kind"];

/**
 * The ways to choose who does a step of this type. There is no item yet for
 * a manager to choose someone for while it is created.
 */
export function performerKinds(type: string): PerformerKind[] {
  return type === CREATE
    ? ["anyone", "team", "person"]
    : ["anyone", "team", "assigned", "person"];
}

/** A step while it is edited. */
export interface DraftStep {
  /** Names the step on the page, wherever it moves. */
  key: string;
  /** Its own name, as it was typed; empty when it goes by its type's. */
  name: string;
  type: string;
  /** What is filled in; a number as it was typed. */
  settings: Record<string, unknown>;
  /** Every part keeps its value while another kind is chosen. */
  performer: {
    kind: PerformerKind | null;
    teamId: string | null;
    userId: string | null;
    exceptions: { programmeId: string; userId: string | null }[];
  };
  /** The `key` of the step an approval returns to, so it follows a move. */
  returnTo: string | null;
}

let made = 0;
const nextKey = () => `step-${++made}`;

const NOBODY: DraftStep["performer"] = {
  kind: null,
  teamId: null,
  userId: null,
  exceptions: [],
};

const fieldsOf = (
  stepTypes: readonly WorkflowStepTypeInfo[],
  type: string,
): StepSettingField[] | undefined =>
  stepTypes.find((one) => one.type === type)?.settings;

/** A setting's value as its control holds it. */
function toControl(field: StepSettingField, value: unknown): unknown {
  return field.kind === "number" && typeof value === "number"
    ? String(value)
    : value;
}

/** A new step, its settings at their defaults. */
export function newStep(
  stepTypes: readonly WorkflowStepTypeInfo[],
  type: string,
): DraftStep {
  const settings: Record<string, unknown> = {};
  for (const field of fieldsOf(stepTypes, type) ?? []) {
    // A switch that must say something says off, as it looks.
    const start =
      field.default ??
      (field.kind === "switch" && field.required ? false : undefined);
    if (start !== undefined) settings[field.name] = toControl(field, start);
  }
  return {
    key: nextKey(),
    name: "",
    type,
    settings,
    performer: NOBODY,
    returnTo: null,
  };
}

/** A saved definition's steps, to edit; `keys` name the steps already shown. */
export function draftOf(
  stepTypes: readonly WorkflowStepTypeInfo[],
  steps: readonly WorkflowStep[],
  keys: readonly string[] = steps.map(nextKey),
): DraftStep[] {
  return steps.map(({ name, type, settings, performer, returnTo }, index) => {
    const fields = new Map(
      fieldsOf(stepTypes, type)?.map((field) => [field.name, field]),
    );
    return {
      key: keys[index] as string,
      name: name ?? "",
      type,
      settings: Object.fromEntries(
        Object.entries(settings).map(([name, value]) => {
          const field = fields.get(name);
          return [name, field ? toControl(field, value) : value];
        }),
      ),
      performer: { ...NOBODY, ...performer },
      returnTo: returnTo === null ? null : (keys[returnTo - 1] ?? null),
    };
  });
}

/**
 * A setting as it is sent, or undefined for one that is not filled in. What
 * is not a number is sent as it was typed, for the server to refuse.
 */
function toSetting(field: StepSettingField, value: unknown): unknown {
  if (typeof value !== "string") return value;
  if (value.trim() === "") return undefined;
  return field.kind === "number" && Number.isFinite(Number(value))
    ? Number(value)
    : value;
}

function toPerformer({
  kind,
  teamId,
  userId,
  exceptions,
}: DraftStep["performer"]): WorkflowPerformerInput | null {
  switch (kind) {
    case null:
      return null;
    case "anyone":
      return { kind };
    case "team":
    case "assigned":
      return { kind, teamId };
    case "person":
      return { kind, userId, exceptions };
  }
}

/**
 * A name as the server takes it: one line. What is pasted may hold a tab or
 * another character that cannot be seen, which nobody could put right.
 */
const oneLine = (text: string) =>
  text
    .toWellFormed()
    .replace(/[\p{Cc}\u2028\u2029]+/gu, " ")
    .trim();

/** The draft as a save sends it. */
export function toInput(
  stepTypes: readonly WorkflowStepTypeInfo[],
  steps: readonly DraftStep[],
): WorkflowStepInput[] {
  return steps.map(({ name, type, settings, performer, returnTo }) => {
    const declared = stepTypes.find((one) => one.type === type);
    const place = steps.findIndex(({ key }) => key === returnTo) + 1;
    return {
      name: oneLine(name) || null,
      type,
      // Only what the type declares now; all of it while the type is gone.
      settings: declared
        ? Object.fromEntries(
            declared.settings.flatMap((field) => {
              const value = toSetting(field, settings[field.name]);
              return value === undefined ? [] : [[field.name, value]];
            }),
          )
        : settings,
      performer:
        declared?.performedBy === "system" ? null : toPerformer(performer),
      returnTo: type === APPROVE && place > 0 ? place : null,
    };
  });
}

/** Adds a step at its place: after the step `after`, or at the end. */
export function insertStep(
  steps: readonly DraftStep[],
  step: DraftStep,
  after?: string,
): DraftStep[] {
  const at = steps.findIndex(({ key }) => key === after) + 1;
  return at === 0
    ? [...steps, step]
    : [...steps.slice(0, at), step, ...steps.slice(at)];
}

/** Moves a step one place; the first step stays where it is. */
export function moveStep(
  steps: readonly DraftStep[],
  key: string,
  by: -1 | 1,
): DraftStep[] {
  const from = steps.findIndex((step) => step.key === key);
  const to = from + by;
  const moved = steps[from];
  if (!moved || from < 1 || to < 1 || to >= steps.length) return [...steps];
  const rest = steps.filter((step) => step !== moved);
  return [...rest.slice(0, to), moved, ...rest.slice(to)];
}

/** Removes a step, and the return of every approval that led to it. */
export function removeStep(
  steps: readonly DraftStep[],
  key: string,
): DraftStep[] {
  return steps
    .filter((step) => step.key !== key)
    .map((step) =>
      step.returnTo === key ? { ...step, returnTo: null } : step,
    );
}

/**
 * The part of a step a problem belongs to: `setting:<name>`, `performer`,
 * `exception:<programme>`, `return`, or `step` for the step as a whole.
 */
export type StepPart =
  "step" | "performer" | "return" | `setting:${string}` | `exception:${string}`;

export interface StepProblem {
  part: StepPart;
  code: WorkflowProblemCode;
  /** What is wrong with a setting. */
  issue?: ValidationIssue;
}

function partsOf({
  code,
  programmeId,
  issues = [],
}: WorkflowProblem): StepProblem[] {
  if (code === "settings_invalid" && issues.length > 0) {
    const seen = new Set<string>();
    return issues.flatMap((issue): StepProblem[] => {
      const name = issue.field.split(".")[0] ?? "";
      // The first thing wrong with a setting is enough to say.
      if (seen.has(name)) return [];
      seen.add(name);
      return [{ part: `setting:${name}`, code, issue }];
    });
  }
  if (programmeId !== undefined) {
    return [{ part: `exception:${programmeId}`, code }];
  }
  if (/^(performer|team|person)_/.test(code)) {
    return [{ part: "performer", code }];
  }
  return [{ part: code.startsWith("return_") ? "return" : "step", code }];
}

/** What is wrong, by the `key` of the step it was found in. */
export type StepProblems = ReadonlyMap<string, readonly StepProblem[]>;

export const NO_PROBLEMS: StepProblems = new Map();

/**
 * The problems of a refused save or switch, each at its step. `keys` are the
 * steps in the order that was sent. Null for any other failure.
 */
export function problemsIn(
  error: unknown,
  keys: readonly string[],
): StepProblems | null {
  if (!(error instanceof ApiError) || error.code !== WORKFLOW_ERRORS.incomplete)
    return null;
  const listed = error.params["problems"];
  if (!Array.isArray(listed)) return null;
  const found = new Map<string, StepProblem[]>();
  for (const problem of listed as unknown as WorkflowProblem[]) {
    const key = keys[problem.step - 1];
    if (key === undefined) continue;
    found.set(key, [...(found.get(key) ?? []), ...partsOf(problem)]);
  }
  return found.size > 0 ? found : null;
}

/** The problems without those of the parts of a step that were changed. */
export function withoutParts(
  problems: StepProblems,
  key: string,
  parts: (part: StepPart) => boolean,
): StepProblems {
  const left = problems.get(key)?.filter(({ part }) => !parts(part));
  if (!left) return problems;
  const next = new Map(problems);
  if (left.length > 0) next.set(key, left);
  else next.delete(key);
  return next;
}

export function saveWorkflow(
  api: Api,
  target:
    { workflowId: string } | { typeId: string; programmeId: string | null },
  steps: WorkflowStepInput[],
): Promise<Workflow> {
  return "workflowId" in target
    ? api(workflowRoutes.saveWorkflow, { params: target, body: { steps } })
    : api(workflowRoutes.createWorkflow, { body: { ...target, steps } });
}

export function setWorkflowActive(
  api: Api,
  workflowId: string,
  active: boolean,
): Promise<Workflow> {
  return api(workflowRoutes.setWorkflowActive, {
    params: { workflowId },
    body: { active },
  });
}

/** How an item type uses its workflow in one workspace. */
export interface TypeSetting extends Pick<
  WorkflowTypeSetting,
  "mode" | "available"
> {
  type: ItemListEntry;
}

/** Every item type with its setting in a workspace the caller manages. */
export async function loadTypeSettings(
  api: Api,
  number: number,
): Promise<TypeSetting[]> {
  const [{ settings }, { entries }] = await Promise.all([
    api(workflowSettingRoutes.listWorkflowSettings, {
      params: { number: String(number) },
    }),
    api(itemTypeRoutes.list),
  ]);
  const types = new Map(entries.map((entry) => [entry.id, entry]));
  return settings.flatMap(({ typeId, mode, available }) => {
    // One added between the two answers is there the next time.
    const type = types.get(typeId);
    return type ? [{ type, mode, available }] : [];
  });
}

export function setTypeSetting(
  api: Api,
  number: number,
  typeId: string,
  mode: WorkflowMode,
): Promise<WorkflowTypeSetting> {
  return api(workflowSettingRoutes.setWorkflowSetting, {
    params: { number: String(number), typeId },
    body: { mode },
  });
}

/** The modes of a type; without a workflow that is on, only free is allowed. */
export function modeOffers({
  available,
}: Pick<TypeSetting, "available">): { mode: WorkflowMode; allowed: boolean }[] {
  return WORKFLOW_MODES.map((mode) => ({
    mode,
    allowed: available || mode === "free",
  }));
}

/** Whether a setting is kept while the type's workflow is off. */
export function withoutEffect({
  mode,
  available,
}: Pick<TypeSetting, "mode" | "available">): boolean {
  return mode !== "free" && !available;
}
