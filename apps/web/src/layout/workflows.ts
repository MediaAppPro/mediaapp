// Made-up workflow definitions for layout.html (#173): the step types of a
// module that is on, one definition with every kind of step and setting, and
// one that is refused for every reason there is. The people, teams, types and
// programmes are those of the other pages, by the same ids.
import {
  WORKFLOW_STEP_NAME_MAX,
  type Workflow,
  type WorkflowProblem,
  type WorkflowStep,
  type WorkflowStepInput,
  type WorkflowStepTypeInfo,
  type WorkflowSummary,
  type WorkflowTypeSetting,
} from "@mediaapp/shared";
import { programmes, types } from "./items.ts";
import { layoutTeams } from "./teams.ts";

const id = (suffix: string) => `0198f2c4-7b8e-7a51-9b3c-2f4d6e8a${suffix}`;

const HASSAN = id("0c20");
const NOOR = id("0c23");
/** Nobody and nothing: a person, a team or a programme that is gone. */
const GONE = id("0fff");

const NIGHT_DESK = layoutTeams(false)[0]?.id ?? "";
const ARCHIVED_TEAM = layoutTeams(true)[0]?.id ?? "";
const [MAGAZINE = "", MORNING = ""] = programmes.map((one) => one.id);

const at = "2026-12-20T09:30:00.000Z";

export const stepTypes: WorkflowStepTypeInfo[] = [
  {
    type: "core/create",
    moduleId: "core",
    name: "app.workflow.step.create",
    performedBy: "person",
    settings: [],
  },
  {
    type: "core/work",
    moduleId: "core",
    name: "app.workflow.step.work",
    performedBy: "person",
    settings: [
      { name: "instructions", kind: "text", required: false, maxLength: 2000 },
    ],
  },
  {
    type: "core/approve",
    moduleId: "core",
    name: "app.workflow.step.approve",
    performedBy: "person",
    settings: [],
  },
  {
    type: "studio/shoot",
    moduleId: "studio",
    name: "studio.steps.shoot",
    performedBy: "person",
    settings: [
      { name: "label", kind: "text", required: true, maxLength: 100 },
      { name: "notes", kind: "text", required: false, maxLength: 1000 },
      { name: "days", kind: "number", required: false, default: 1 },
      { name: "urgent", kind: "switch", required: false, default: false },
      {
        name: "place",
        kind: "choice",
        required: true,
        options: ["studio", "outside"],
      },
      { name: "cameras", kind: "other", required: false },
    ],
  },
  {
    type: "studio/copy",
    moduleId: "studio",
    name: "studio.steps.copy",
    performedBy: "system",
    settings: [],
  },
];

const summary = (
  suffix: string,
  typeId: string | undefined,
  fields: Partial<WorkflowSummary> = {},
): WorkflowSummary => ({
  id: id(suffix),
  typeId: typeId ?? "",
  programmeId: null,
  version: 1,
  active: false,
  createdAt: at,
  updatedAt: at,
  ...fields,
});

/** The id the page of a new definition is answered with. */
export const NEW_WORKFLOW = id("0a09");

export const workflows: WorkflowSummary[] = [
  summary("0a01", types[0]?.id, { version: 12, active: true }),
  // The longest names there are.
  summary("0a02", types[6]?.id, { programmeId: programmes[2]?.id ?? null }),
  summary("0a03", types[2]?.id, { version: 3 }),
];

const step = (type: string, fields: Partial<WorkflowStep> = {}) => ({
  name: null,
  type,
  settings: {},
  performer: null,
  returnTo: null,
  ...fields,
});

const shoot = {
  label: "تصوير المقدمة والمقابلة في الاستوديو الشمالي",
  notes: "Two cameras, and the long microphone cable from the store.",
  days: 2,
  urgent: true,
  place: "studio",
};

const complete: WorkflowStep[] = [
  step("core/create", { performer: { kind: "anyone" } }),
  step("studio/shoot", {
    settings: shoot,
    performer: {
      kind: "person",
      userId: HASSAN,
      exceptions: [{ programmeId: MAGAZINE, userId: NOOR }],
    },
  }),
  step("studio/copy"),
  step("core/approve", {
    performer: { kind: "assigned", teamId: NIGHT_DESK },
    returnTo: 2,
  }),
];

/** Three approvals: two return to one step, one of them over the third. */
const long: WorkflowStep[] = [
  ...complete,
  step("studio/shoot", {
    settings: shoot,
    performer: { kind: "team", teamId: NIGHT_DESK },
  }),
  step("core/approve", {
    performer: { kind: "person", userId: NOOR, exceptions: [] },
    returnTo: 5,
  }),
  step("studio/copy"),
  step("core/approve", { performer: { kind: "anyone" }, returnTo: 2 }),
];

/** The longest name a step can have, with a word that does not break. */
export const LONGEST_NAME = `The last look, by ${"northernstudio".repeat(6)}`
  .slice(0, WORKFLOW_STEP_NAME_MAX)
  .padEnd(WORKFLOW_STEP_NAME_MAX, "o");

/** The names of four approvals, in the order of their steps. */
export const APPROVALS = [
  "Facts",
  "اللغة والأسلوب",
  "Legal",
  LONGEST_NAME,
] as const;

export const WORK_NAME = "Film the introduction";
export const INSTRUCTIONS =
  "Two cameras, in the north studio.\nأبقِ اللقطات الطويلة.";

/** Work outside the app and four approvals, each with a name of its own. */
const named: WorkflowStep[] = [
  step("core/create", { performer: { kind: "anyone" } }),
  step("core/work", {
    name: WORK_NAME,
    settings: { instructions: INSTRUCTIONS },
    performer: { kind: "team", teamId: NIGHT_DESK },
  }),
  ...APPROVALS.map((name) =>
    step("core/approve", { name, performer: { kind: "anyone" }, returnTo: 2 }),
  ),
];

const broken: WorkflowStep[] = [
  step("core/create", { performer: { kind: "team", teamId: ARCHIVED_TEAM } }),
  step("core/create", {
    performer: {
      kind: "person",
      userId: GONE,
      exceptions: [
        { programmeId: GONE, userId: NOOR },
        { programmeId: MAGAZINE, userId: NOOR },
        { programmeId: MORNING, userId: NOOR },
      ],
    },
  }),
  step("studio/shoot", { settings: { label: "x", days: 0 } }),
  step("billing/charge"),
  step("core/approve", { performer: { kind: "anyone" } }),
  step("core/approve", {
    performer: { kind: "team", teamId: GONE },
    returnTo: 1,
  }),
  step("studio/copy"),
  step("studio/shoot", {
    settings: shoot,
    performer: { kind: "team", teamId: NIGHT_DESK },
  }),
  step("studio/shoot", {
    settings: shoot,
    performer: { kind: "person", userId: HASSAN, exceptions: [] },
  }),
];

/** Every problem the server can name, at the steps of `broken`. */
export const problems: WorkflowProblem[] = [
  { step: 1, code: "create_missing" },
  { step: 1, code: "team_archived" },
  { step: 2, code: "create_not_first" },
  { step: 2, code: "person_not_member" },
  { step: 2, code: "programme_not_found", programmeId: GONE },
  { step: 2, code: "programme_repeated", programmeId: MAGAZINE },
  { step: 2, code: "person_missing", programmeId: MORNING },
  {
    step: 3,
    code: "settings_invalid",
    issues: [
      { in: "body", field: "label", code: "too_short", minimum: 3 },
      { in: "body", field: "days", code: "too_small", minimum: 1 },
      { in: "body", field: "place", code: "missing" },
    ],
  },
  { step: 3, code: "performer_missing" },
  { step: 4, code: "type_unavailable" },
  { step: 5, code: "return_missing" },
  { step: 6, code: "return_not_earlier" },
  { step: 6, code: "team_not_found" },
  { step: 7, code: "return_not_allowed" },
  { step: 7, code: "performer_not_allowed" },
  { step: 8, code: "team_missing" },
  { step: 9, code: "person_missing" },
];

const definitions = { complete, long, named, broken };

/** One definition; the broken one is refused when it is turned on. */
export function layoutWorkflow(
  kind: keyof typeof definitions = "complete",
): Workflow {
  return {
    ...(workflows[kind === "broken" ? 2 : 0] as WorkflowSummary),
    steps: definitions[kind],
  };
}

/**
 * Each type's setting in a workspace: every mode, two without effect (the
 * longest name is one of them), and two that can only be free.
 */
export const typeSettings: WorkflowTypeSetting[] = (
  [
    ["required", true],
    ["optional", true],
    ["free", true],
    ["required", false],
    ["free", false],
    ["free", true],
    ["optional", false],
  ] as const
).map(([mode, available], index) => ({
  typeId: types[index]?.id ?? "",
  mode,
  available,
}));

/** What is missing in steps that are to be saved, as the server finds it. */
export const missingIn = (
  steps: readonly WorkflowStepInput[],
): WorkflowProblem[] =>
  steps.flatMap(({ type, settings, performer, returnTo }, index) => {
    const known = stepTypes.find((one) => one.type === type);
    const step = index + 1;
    const found: WorkflowProblem[] = [];
    const issues = (known?.settings ?? [])
      .filter(({ name, required }) => required && settings[name] === undefined)
      .map(({ name }) => ({
        in: "body" as const,
        field: name,
        code: "missing" as const,
      }));
    if (issues.length > 0) {
      found.push({ step, code: "settings_invalid", issues });
    }
    if (known?.performedBy === "person" && !performer) {
      found.push({ step, code: "performer_missing" });
    }
    if (type === "core/approve" && returnTo === null) {
      found.push({ step, code: "return_missing" });
    }
    return found;
  });
