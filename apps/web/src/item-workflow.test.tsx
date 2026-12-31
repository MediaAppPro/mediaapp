// The workflow on the item page (#173): each state of a step, each reason for
// waiting, what a person may do, how it ended, and its history. The browser
// test (layout/item-workflow-browser.test.ts) presses the buttons.
import {
  type ItemWorkflow as Run,
  type ItemWorkflowOpenStep,
  type ItemWorkflowStep,
  type Locale,
  WORKFLOW_EXCEPTION_KINDS,
  WORKFLOW_STEP_ERRORS,
  WORKFLOW_WAITS,
  type WorkflowMoveEntry,
  workflowRunRoutes,
} from "@mediaapp/shared";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { renderToString } from "react-dom/server";
import { I18nextProvider } from "react-i18next";
import { type Api, ApiError } from "./api.ts";
import { EXPLAINED_ERRORS, errorMessage } from "./explain.ts";
import { createI18n, loadModuleMessages } from "./i18n.ts";
import { loadItemWorkflow } from "./items/data.ts";
import { ItemWorkflow } from "./items/workflow.tsx";
import { studio } from "./layout/studio.tsx";

const id = (n: number) =>
  `0198f2c4-7b8e-7a51-9b3c-2f4d6e8a0e${String(n).padStart(2, "0")}`;
const ME = id(1);
const HASSAN = id(2);
/** In the organization, but not in the names the page has. */
const UNNAMED = id(3);
const people = new Map([
  [ME, "Sara"],
  [HASSAN, "Hassan"],
]);

const stepOf = (
  position: number,
  fields: Partial<ItemWorkflowStep> = {},
): ItemWorkflowStep => ({
  position,
  ownName: null,
  type: "studio/shoot",
  moduleId: "studio",
  name: "studio.steps.shoot",
  page: null,
  performer: { kind: "anyone", team: null, userId: null, active: true },
  returnTo: null,
  skipped: false,
  ...fields,
});
const approval = (position: number): ItemWorkflowStep =>
  stepOf(position, {
    type: "core/approve",
    moduleId: "core",
    name: "app.workflow.step.approve",
    performer: {
      kind: "assigned",
      team: { name: "Night desk", archived: false },
      userId: null,
      active: true,
    },
    returnTo: 2,
  });
const steps = [
  stepOf(1, {
    type: "core/create",
    moduleId: "core",
    name: "app.workflow.step.create",
  }),
  stepOf(2, { page: "/studio/projects" }),
  approval(3),
];

const NOTHING = {
  claim: false,
  release: false,
  assign: null,
  finish: [],
  again: false,
};

/** A workflow at its second step, which nobody has. */
function runOf(
  open: Partial<ItemWorkflowOpenStep> = {},
  fields: Partial<Run> = {},
): Run {
  const position = fields.position ?? 2;
  return {
    id: id(10),
    state: "running",
    position,
    steps,
    exceptions: null,
    end: null,
    step: {
      id: id(11),
      position,
      type: "studio/shoot",
      holder: null,
      waits: "not_taken",
      failure: null,
      instructions: null,
      actions: NOTHING,
      ...open,
    },
    ...fields,
  };
}

const move = (fields: Partial<WorkflowMoveEntry>): WorkflowMoveEntry => ({
  id: id(20),
  at: "2026-12-20T09:00:00.000Z",
  position: 2,
  action: "claimed",
  actorId: HASSAN,
  userId: null,
  fromUserId: null,
  to: null,
  system: false,
  outcome: null,
  note: null,
  ...fields,
});

const never = (() => Promise.reject(new Error("not asked"))) as unknown as Api;

async function shown(
  run: Run,
  entries: WorkflowMoveEntry[] = [],
  locale: Locale = "en",
  nextCursor: string | null = null,
): Promise<string> {
  const i18n = await createI18n(locale, [studio]);
  await loadModuleMessages(i18n, [studio.id]);
  const router = createRouter({
    history: createMemoryHistory(),
    routeTree: createRootRoute({
      component: () => (
        <ItemWorkflow
          itemId={id(30)}
          data={{ run, moves: { entries, nextCursor } }}
          people={people}
          viewerId={ME}
          api={never}
          onChanged={() => Promise.resolve()}
        />
      ),
    }),
  });
  await router.load();
  return renderToString(
    <I18nextProvider i18n={i18n}>
      <RouterProvider router={router} />
    </I18nextProvider>,
  );
}

/** The text of a page, without its markup and marks around names. */
const textOf = (html: string) =>
  html
    .replace(/<!--.*?-->/g, "")
    .replace(/<[^>]*>/g, "|")
    .replace(/[\u2066-\u2069]/g, "")
    .replace(/&#x27;/g, "'")
    .replace(/\|+/g, "|");

/** The markup of the nth step. */
const stepIn = (html: string, nth: number) =>
  html.split("data-workflow-step=")[nth]?.split("</li>")[0] ?? "";

const buttonsIn = (html: string) =>
  [...html.matchAll(/<button.*?<\/button>/g)].map(([one]) =>
    textOf(one).replaceAll("|", ""),
  );

describe("the workflow on the item page", () => {
  it("shows the steps in order, and which one the item is at", async () => {
    const html = await shown(runOf());
    expect(html).toContain('data-workflow="running"');
    expect(textOf(stepIn(html, 1))).toContain("Step 1:|Create|Done|");
    expect(textOf(stepIn(html, 2))).toContain("Step 2:|Shoot|Now|");
    expect(textOf(stepIn(html, 3))).toContain("Step 3:|Approve|");
    expect(textOf(stepIn(html, 3))).not.toContain("Done");
    expect(html.match(/aria-current="step"/g)).toHaveLength(1);
    expect(stepIn(html, 2)).toContain('aria-current="step"');
    // Only a step with a page of its own leads there.
    expect(stepIn(html, 2)).toContain('href="/studio/projects"');
    expect(html.match(/<a /g)).toHaveLength(1);
  });

  it("shows who does each step", async () => {
    const team = { name: "Night desk", archived: false };
    const kinds: [Partial<ItemWorkflowStep>, string][] = [
      [{}, "Anyone who can open the item"],
      [
        { performer: { kind: "team", team, userId: null, active: true } },
        "Anyone in Night desk",
      ],
      [
        { performer: { kind: "assigned", team, userId: null, active: true } },
        "Someone a manager chooses from Night desk",
      ],
      [
        { performer: { kind: "person", team: null, userId: ME, active: true } },
        "You",
      ],
      [
        {
          performer: {
            kind: "person",
            team: null,
            userId: HASSAN,
            active: true,
          },
        },
        "Hassan",
      ],
      [
        {
          performer: {
            kind: "person",
            team: null,
            userId: UNNAMED,
            active: true,
          },
        },
        "A member",
      ],
      [
        {
          performer: {
            kind: "person",
            team: null,
            userId: UNNAMED,
            active: false,
          },
        },
        "Someone who is no longer a member",
      ],
      [{ performer: null }, "The system"],
      [
        {
          performer: {
            kind: "team",
            team: { ...team, archived: true },
            userId: null,
            active: true,
          },
        },
        "Night desk (archived)",
      ],
    ];
    const html = await shown(
      runOf({}, { steps: kinds.map(([one], n) => stepOf(n + 1, one)) }),
    );
    const said = kinds.map((_, n) => textOf(stepIn(html, n + 1)));
    kinds.forEach(([, words], n) => expect(said[n]).toContain(words));
  });

  it("shows who has the step", async () => {
    const held = async (userId: string | null, active = true) =>
      textOf(await shown(runOf({ holder: { userId, active }, waits: null })));
    expect(await held(ME)).toContain("You have this step.");
    expect(await held(HASSAN)).toContain("Hassan has this step.");
    expect(await held(UNNAMED)).toContain("A member has this step.");
    expect(await held(null, false)).toContain(
      "A removed account has this step.",
    );
  });

  it("says why the step waits, for each reason in both languages", async () => {
    const said: string[] = [];
    for (const locale of ["en", "ar"] as const) {
      const { t } = await createI18n(locale, []);
      for (const waits of WORKFLOW_WAITS) {
        const sentence = t(`app.items.workflow.waits.${waits}`);
        const html = await shown(runOf({ waits }), [], locale);
        expect(html).toContain(`data-waits="${waits}"`);
        expect(textOf(stepIn(html, 2))).toContain(sentence);
        said.push(sentence);
      }
    }
    expect(new Set(said).size).toBe(WORKFLOW_WAITS.length * 2);
    expect(await shown(runOf({ waits: null }))).not.toContain("data-waits");
  });

  it("names a step by its bare type while its module is off", async () => {
    const off = [steps[0], stepOf(2, { name: null }), steps[2]].filter(
      (one) => one !== undefined,
    );
    const html = await shown(runOf({ waits: "module_off" }, { steps: off }), [
      move({ action: "finished", outcome: "cut_short" }),
    ]);
    expect(textOf(stepIn(html, 2))).toContain("|studio/shoot|");
    expect(textOf(html)).toContain("Finished step 2, studio/shoot: cut_short");
  });

  it("tells steps of one type apart by their own names, in the history too", async () => {
    const names = ["Facts", "اللغة", "Legal", "Last look"];
    const four = names.map((ownName, index) => ({
      ...approval(2 + index),
      ownName,
    }));
    const [create] = steps as [ItemWorkflowStep];
    for (const locale of ["en", "ar"] as const) {
      const html = await shown(
        runOf({}, { steps: [create, ...four, approval(6)] }),
        [
          ...names.map((_, index) =>
            move({
              id: id(40 + index),
              action: "finished",
              position: 2 + index,
              outcome: "approve",
            }),
          ),
          move({ id: id(50), action: "skipped", position: 2, to: 4 }),
        ],
        locale,
      );
      const { t } = await createI18n(locale, []);
      const type = t("app.workflow.step.approve");
      names.forEach((name, index) => {
        const step = textOf(stepIn(html, 2 + index));
        expect(step).toContain(`|${name}|`);
        expect(step).not.toContain(`|${type}|`);
      });
      // One without a name goes by its type's.
      expect(textOf(stepIn(html, 6))).toContain(`|${type}|`);
      const said = (key: string, values: Record<string, unknown>) =>
        t(`app.items.workflow.moved.${key}`, values).replace(
          /[\u2066-\u2069]/g,
          "",
        );
      names.forEach((name, index) => {
        expect(textOf(html)).toContain(
          said("approve", { number: 2 + index, name }),
        );
      });
      expect(textOf(html)).toContain(
        said("skipped", {
          number: 2,
          name: "Facts",
          toNumber: 4,
          toName: "Legal",
        }),
      );
    }
  });

  it("shows work outside the app with its instructions and one button", async () => {
    const work = stepOf(2, {
      type: "core/work",
      moduleId: "core",
      name: "app.workflow.step.work",
    });
    const three = [steps[0] as ItemWorkflowStep, work, approval(3)];
    for (const [locale, button, moved] of [
      ["en", "Finish this step", "Finished step 2, Work outside the app|"],
      ["ar", "إنهاء هذه الخطوة", "عمل خارج التطبيق"],
    ] as const) {
      const html = await shown(
        runOf(
          {
            type: "core/work",
            holder: { userId: ME, active: true },
            waits: null,
            instructions: "Two cameras.\n<b>Long</b> takes.",
            actions: {
              ...NOTHING,
              finish: [{ outcome: "done", needsNote: false }],
            },
          },
          { steps: three },
        ),
        [move({ action: "finished", outcome: "done" })],
        locale,
      );
      expect(html).toContain("data-instructions");
      expect(html).toContain("Two cameras.\n&lt;b&gt;Long&lt;/b&gt; takes.");
      expect(buttonsIn(html)).toEqual([button]);
      expect(textOf(html)).toContain(moved);
    }
    const other = await shown(runOf({ type: "core/work" }, { steps: three }));
    expect(other).not.toContain("data-instructions");
  });

  it("offers what the person may do, and nothing else", async () => {
    const actions = async (
      may: Partial<ItemWorkflowOpenStep["actions"]>,
      open: Partial<ItemWorkflowOpenStep> = {},
      fields: Partial<Run> = {},
    ) =>
      buttonsIn(
        await shown(
          runOf({ actions: { ...NOTHING, ...may }, ...open }, fields),
        ),
      );
    expect(await actions({})).toEqual([]);
    expect(await actions({ claim: true })).toEqual(["Take this step"]);
    expect(await actions({ release: true })).toEqual(["Give it back"]);
    expect(await actions({ assign: [ME, HASSAN] })).toEqual([
      "Choose who does it",
    ]);
    const mine = { holder: { userId: ME, active: true }, waits: null };
    expect(await actions({ assign: [ME, HASSAN] }, mine)).toEqual([
      "Choose someone else",
    ]);
    // Nobody but the one who has it.
    expect(await actions({ assign: [ME] }, mine)).toEqual([]);
    const outcomes = (...names: string[]) =>
      names.map((outcome) => ({ outcome, needsNote: false }));
    expect(
      await actions({ finish: outcomes("done", "cut_short") }, mine),
    ).toEqual(["Everything is shot", "Shot in part"]);
    expect(
      await actions(
        {
          finish: outcomes(
            "approve",
            "approve_with_changes",
            "return",
            "reject",
          ),
        },
        mine,
        { position: 3 },
      ),
    ).toEqual(["Approve", "Approve with changes", "Return", "Reject"]);
  });

  it("says when the team has nobody to choose", async () => {
    const html = await shown(
      runOf({ waits: "not_chosen", actions: { ...NOTHING, assign: [] } }),
    );
    expect(textOf(html)).toContain("The team has nobody to choose from.");
    expect(buttonsIn(html)).toEqual([]);
  });

  it("says that it is done or rejected, by whom and why", async () => {
    const at = "2026-12-21T10:00:00.000Z";
    const done = await shown(
      runOf(
        {},
        {
          state: "done",
          position: 3,
          step: null,
          end: { at, userId: HASSAN, system: false, note: null },
        },
      ),
    );
    expect(textOf(done)).toContain(
      "The workflow is done.|Hassan| · Dec 21, 2026",
    );
    expect(textOf(stepIn(done, 3))).toContain("Approve|Done");
    expect(done).not.toContain("data-note");
    expect(done).not.toContain('aria-current="step"');

    for (const [locale, words] of [
      ["en", "The item was rejected, which ended the workflow.|You|"],
      ["ar", "رُفض العنصر، فانتهى سير العمل."],
    ] as const) {
      const rejected = await shown(
        runOf(
          {},
          {
            state: "rejected",
            position: 3,
            step: null,
            end: {
              at,
              userId: ME,
              system: false,
              note: "Shown elsewhere\nlast week",
            },
          },
        ),
        [],
        locale,
      );
      expect(textOf(rejected)).toContain(words);
      expect(textOf(rejected)).toContain("Shown elsewhere\nlast week");
      expect(textOf(stepIn(rejected, 3))).toContain(
        locale === "en" ? "Approve|Rejected" : "اعتماد|مرفوض",
      );
      expect(buttonsIn(rejected)).toEqual([]);
      // Latin digits in both languages.
      expect(textOf(rejected)).not.toMatch(/[٠-٩]/);
    }
  });

  it("shows that a step failed and why, and runs it again for a manager", async () => {
    for (const [locale, failed, none, system, again] of [
      [
        "en",
        "Now|Failed|",
        "Its module gave no reason.",
        "The system",
        "Start it again",
      ],
      ["ar", "الآن|فشلت|", "لم تذكر وحدتها سببًا.", "النظام", "بدؤها من جديد"],
    ] as const) {
      const at = (note: string | null, may: boolean) =>
        shown(
          runOf({
            waits: "failed",
            failure: { note },
            actions: { ...NOTHING, again: may },
          }),
          [move({ action: "failed", actorId: null, system: true, note })],
          locale,
        );
      const told = await at("The shelf is <full>", true);
      expect(textOf(stepIn(told, 2))).toContain(failed);
      expect(textOf(stepIn(told, 2))).toContain("The shelf is &lt;full&gt;");
      expect(textOf(told)).not.toContain(none);
      expect(textOf(told)).toContain(`|${system}| · `);
      expect(buttonsIn(told)).toEqual([again]);
      const silent = await at(null, false);
      expect(textOf(stepIn(silent, 2))).toContain(none);
      expect(silent).not.toContain("data-note");
      expect(buttonsIn(silent)).toEqual([]);
    }
    expect(await shown(runOf())).not.toContain("data-failed");
  });

  it("says that the system is at work on its step, unless that waits", async () => {
    const own = steps.map((step) => ({ ...step, performer: null }));
    for (const [locale, words] of [
      ["en", "The system is doing it now."],
      ["ar", "ينفّذها النظام الآن."],
    ] as const) {
      const at = (waits: "module_off" | null) =>
        shown(runOf({ waits, actions: NOTHING }, { steps: own }), [], locale);
      expect(textOf(stepIn(await at(null), 2))).toContain(words);
      expect(textOf(await at("module_off"))).not.toContain(words);
    }
    expect(await shown(runOf())).not.toContain("data-working");
  });

  it("says that a step of the system ended it", async () => {
    const at = "2026-12-21T10:00:00.000Z";
    const end = { at, userId: null, system: true, note: null };
    for (const [locale, words] of [
      ["en", "The workflow is done.|The system| · "],
      ["ar", "اكتمل سير العمل.|النظام| · "],
    ] as const) {
      const html = await shown(
        runOf({}, { state: "done", position: 3, step: null, end }),
        [],
        locale,
      );
      expect(textOf(html)).toContain(words);
    }
  });

  it("shows a skipped step as skipped, and not as done", async () => {
    const passed = steps.map((step) => ({ ...step, skipped: true }));
    for (const [locale, skipped, done] of [
      ["en", "Skipped", "Done"],
      ["ar", "متجاوَزة", "منجزة"],
    ] as const) {
      const html = await shown(runOf({}, { steps: passed }), [], locale);
      expect(textOf(stepIn(html, 1))).toContain(`|${skipped}|`);
      expect(textOf(stepIn(html, 1))).not.toContain(done);
      // Those the item is at, or comes to again, are not.
      for (const nth of [2, 3]) {
        expect(textOf(stepIn(html, nth))).not.toContain(skipped);
      }
    }
  });

  it("has the exceptions in a menu, only for who may make them", async () => {
    const kinds = [...WORKFLOW_EXCEPTION_KINDS];
    const offered = { stepId: id(11), kinds };
    expect(buttonsIn(await shown(runOf()))).toEqual([]);
    expect(buttonsIn(await shown(runOf({}, { exceptions: offered })))).toEqual([
      "Exceptions",
    ]);
    expect(
      buttonsIn(await shown(runOf({}, { exceptions: offered }), [], "ar")),
    ).toEqual(["الاستثناءات"]);
  });

  it("shows a workflow that was cancelled, by whom and why", async () => {
    const html = await shown(
      runOf(
        {},
        {
          state: "cancelled",
          step: null,
          end: {
            at: "2026-12-21T10:00:00.000Z",
            userId: HASSAN,
            system: false,
            note: "Dropped",
          },
        },
      ),
    );
    expect(textOf(html)).toContain("The workflow was cancelled.|Hassan|");
    expect(textOf(html)).toContain("|Dropped|");
    expect(textOf(stepIn(html, 2))).not.toContain("Done");
  });

  it("shows a workflow that ended while it was read", async () => {
    const html = await shown(runOf({}, { step: null }));
    expect(textOf(stepIn(html, 2))).toContain("Now");
    expect(buttonsIn(html)).toEqual([]);
  });

  it("tells each move, with who, when and the note", async () => {
    const cases: [Partial<WorkflowMoveEntry>, string][] = [
      [
        { action: "claimed" },
        "Hassan| · Dec 20, 2026, 9:00 AM|Took step 2, Shoot|",
      ],
      [{ action: "released", actorId: ME }, "Gave back step 2, Shoot|"],
      [{ action: "assigned", userId: ME }, "Chose you for step 2, Shoot|"],
      [
        { action: "assigned", actorId: ME, userId: HASSAN },
        "Chose Hassan for step 2, Shoot|",
      ],
      [
        { action: "assigned", actorId: null, userId: HASSAN },
        "Was given step 2, Shoot|",
      ],
      [
        { action: "finished", outcome: "cut_short", note: "One camera" },
        "Finished step 2, Shoot: Shot in part|One camera|",
      ],
      [
        { action: "finished", position: 1, outcome: "created" },
        "Finished step 1, Create|",
      ],
      [
        { action: "finished", position: 3, outcome: "approve" },
        "Approved at step 3, Approve|",
      ],
      [
        {
          action: "finished",
          position: 3,
          outcome: "approve_with_changes",
          note: "A new title",
        },
        "Approved with changes at step 3, Approve|A new title|",
      ],
      [
        { action: "finished", position: 3, outcome: "return", note: "Again" },
        "Returned the item at step 3, Approve|Again|",
      ],
      [
        { action: "finished", position: 3, outcome: "reject", note: "No" },
        "Rejected the item at step 3, Approve|No|",
      ],
      [
        { action: "passed", position: 3, actorId: null },
        "Step 3, Approve, passed by itself: it was approved with changes before.|",
      ],
      [
        {
          action: "reassigned",
          userId: ME,
          fromUserId: HASSAN,
          note: "He is ill",
        },
        "|Exception|Gave step 2, Shoot, to someone else. Now: You. Before: Hassan.|He is ill|",
      ],
      [
        { action: "reassigned", userId: HASSAN },
        "|Exception|Gave out step 2, Shoot. Now: Hassan.|",
      ],
      [
        { action: "skipped", to: 3, note: "Shot before" },
        "|Exception|Skipped step 2, Shoot. The item went on to step 3, Approve.|Shot before|",
      ],
      [
        { action: "skipped", position: 3 },
        "|Exception|Skipped step 3, Approve. The workflow was then done.|",
      ],
      [
        { action: "moved_back", position: 3, to: 2 },
        "|Exception|Moved the item from step 3, Approve, back to step 2, Shoot|",
      ],
      [
        { action: "lifted", position: 3, to: 1 },
        "|Exception|Lifted the rejection at step 3, Approve. The item went to step 1, Create.|",
      ],
      [
        { action: "cancelled", note: "Dropped" },
        "|Exception|Cancelled the workflow at step 2, Shoot|Dropped|",
      ],
      [
        { action: "failed", note: "No light" },
        "Hassan| · Dec 20, 2026, 9:00 AM|Could not do step 2, Shoot|No light|",
      ],
      [
        { action: "run_again", actorId: ME },
        "You| · Dec 20, 2026, 9:00 AM|Started step 2, Shoot, again|",
      ],
      [
        {
          action: "finished",
          actorId: null,
          system: true,
          outcome: "cut_short",
        },
        "The system| · Dec 20, 2026, 9:00 AM|Finished step 2, Shoot: Shot in part|",
      ],
      [{ actorId: null }, "A removed account|"],
    ];
    const entries = cases.map(([fields], n) =>
      move({ ...fields, id: id(40 + n) }),
    );
    const english = await shown(runOf(), entries);
    // Only a manager's exceptions are marked as such.
    expect(english.match(/data-exception=/g)).toHaveLength(7);
    const text = textOf(english).replaceAll("| |", "|");
    let from = 0;
    for (const [, words] of cases) {
      const found = text.indexOf(words, from);
      expect([words, found >= from]).toEqual([words, true]);
      from = found;
    }
    // Every move has words of its own in Arabic too.
    const { t } = await createI18n("ar", []);
    const arabic = textOf(await shown(runOf(), entries, "ar"));
    expect(arabic).not.toContain("app.items");
    expect(arabic).toContain("مرّت الخطوة 3، اعتماد، تلقائيًا");
    expect(arabic).toContain(t("app.items.workflow.removed_account"));
  });

  it("offers older moves only when there are more", async () => {
    const more = "Show older moves";
    expect(await shown(runOf(), [move({})])).not.toContain(more);
    expect(await shown(runOf(), [move({})], "en", id(20))).toContain(more);
  });

  it("reads the history only of an item that has a workflow", async () => {
    const asked: unknown[] = [];
    const answering = (workflow: Run | null) =>
      (async (route: unknown) => {
        asked.push(route);
        return route === workflowRunRoutes.getItemWorkflow
          ? { workflow }
          : { entries: [], nextCursor: null };
      }) as unknown as Api;
    expect(await loadItemWorkflow(answering(null), id(30))).toBeNull();
    expect(asked).toEqual([workflowRunRoutes.getItemWorkflow]);
    const run = runOf();
    expect(await loadItemWorkflow(answering(run), id(30))).toEqual({
      run,
      moves: { entries: [], nextCursor: null },
    });
  });

  it("has a sentence of its own for every refusal, in both languages", async () => {
    const all: string[] = [];
    for (const locale of ["en", "ar"] as const) {
      const { t } = await createI18n(locale, []);
      all.push(t("app.error.general"));
      for (const code of Object.values(WORKFLOW_STEP_ERRORS)) {
        expect(EXPLAINED_ERRORS).toContain(code);
        all.push(errorMessage(t, new ApiError(409, code)));
      }
    }
    expect(new Set(all).size).toBe(all.length);
  });
});
