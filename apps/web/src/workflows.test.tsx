// Settings → Workflows (#173): who is shown it, the list, a definition's
// page, and what the page sends and is told. The router loads in memory
// against a made-up API and React renders to a string; pressing is checked
// in a browser (layout/workflows-browser.test.ts).
import {
  type Bootstrap,
  type Locale,
  WORKFLOW_ERRORS,
  WORKFLOW_PERMISSIONS,
  type WorkflowProblem,
  accountRoutes,
  itemTypeRoutes,
  linkKindRoutes,
  programmeRoutes,
  teamRoutes,
  workflowRoutes,
} from "@mediaapp/shared";
import { createMemoryHistory } from "@tanstack/react-router";
import { renderToString } from "react-dom/server";
import { type Api, ApiError } from "./api.ts";
import { App } from "./app.tsx";
import { EXPLAINED_ERRORS, errorMessage } from "./explain.ts";
import { createI18n } from "./i18n.ts";
import { kinds, programmes, types } from "./layout/items.ts";
import { layoutTeams } from "./layout/teams.ts";
import {
  APPROVALS,
  WORK_NAME,
  layoutWorkflow,
  problems,
  stepTypes,
  workflows,
} from "./layout/workflows.ts";
import { problemText } from "./pages/workflow-step.tsx";
import { createAppRouter } from "./router.tsx";
import {
  APPROVE,
  CREATE,
  type DraftStep,
  draftOf,
  insertStep,
  moveStep,
  newStep,
  problemsIn,
  removeStep,
  toInput,
  withoutParts,
} from "./workflow-admin.ts";
import { readWorkflowView, workflowViewKey } from "./workflow-view.ts";
import type { Store } from "./preferences.ts";

const id = (suffix: string) => `0198f2c4-7b8e-7a51-9b3c-2f4d6e8a${suffix}`;
const user = { id: id("0c10"), name: "Sara", email: "sara@example.test" };

const bootstrap = (role: Bootstrap["role"]): Bootstrap => ({
  orgId: id("0c12"),
  orgName: "Northern Studio",
  role,
  primaryOwner: false,
  modules: [],
  permissions: role === "member" ? [] : [WORKFLOW_PERMISSIONS.manage],
  emailSettings: false,
  workspaces: [],
  workspace: null,
  manageMembersIn: [],
  leadsTeam: role === "member",
  severalWorkspaces: false,
});

async function renderAt(
  path: string,
  role: Bootstrap["role"],
  locale: Locale = "en",
  empty = false,
  kind: Parameters<typeof layoutWorkflow>[0] = "complete",
) {
  const calls: unknown[] = [];
  const api = (async (route: unknown, input?: { params?: object }) => {
    calls.push(route);
    if (route === workflowRoutes.listWorkflows) {
      return { workflows: empty ? [] : [...workflows] };
    }
    if (route === workflowRoutes.listWorkflowStepTypes) return { stepTypes };
    if (route === workflowRoutes.getWorkflow) {
      const workflow = layoutWorkflow(kind);
      const { workflowId } = input?.params as { workflowId: string };
      if (workflowId === workflow.id) return workflow;
      throw new ApiError(404, WORKFLOW_ERRORS.notFound);
    }
    if (route === itemTypeRoutes.list) return { entries: types };
    if (route === linkKindRoutes.list) return { entries: kinds };
    if (route === programmeRoutes.listProgrammes) return { programmes };
    if (route === teamRoutes.listTeams) {
      return { teams: [...layoutTeams(false), ...layoutTeams(true)] };
    }
    if (route === accountRoutes.listMemberNames) {
      return { members: [{ userId: id("0c20"), name: "Hassan" }] };
    }
    throw new ApiError(404, "error.request.invalid");
  }) as Api;
  const i18n = await createI18n(locale, []);
  const router = createAppRouter({
    modules: [],
    bootstrap: bootstrap(role),
    user,
    api,
    history: createMemoryHistory({ initialEntries: [path] }),
  });
  await router.load();
  const html = renderToString(<App i18n={i18n} router={router} />)
    .replace(/[\u2068\u2069]/g, "")
    .replaceAll("<!-- -->", "");
  return { html, calls };
}

const ARABIC_DIGITS = /[٠-٩۰-۹]/;

describe("Settings → Workflows", () => {
  it("is not there for a member, and asks the server nothing", async () => {
    for (const path of [
      "/settings/workflows",
      "/settings/workflows/new",
      `/settings/workflows/${workflows[0]?.id}`,
    ]) {
      const { html, calls } = await renderAt(path, "member");
      expect(html).toContain(">Page not found<");
      expect(html).not.toContain('href="/settings/workflows"');
      expect(calls).toEqual([]);
    }
  });

  it("lists each definition by type and programme, with its version and state", async () => {
    const { html } = await renderAt("/settings/workflows", "admin");
    const rows = [...html.matchAll(/<tr.*?<\/tr>/gs)].slice(1).map(([row]) =>
      row
        .replace(/<[^>]+>/g, "|")
        .split(/\|+/)
        .filter(Boolean),
    );
    expect(rows).toEqual([
      ["Episode", "Any programme", "12", "On"],
      ["Reel", "Any programme", "3", "Off"],
      ["Behind the scenes", programmes[2]?.name, "1", "Off"],
    ]);
    expect(html).toContain('href="/settings/workflows/new"');
  });

  it("speaks Arabic, with Latin digits", async () => {
    const { html } = await renderAt("/settings/workflows", "owner", "ar");
    for (const text of ["سير العمل", "حلقة", "أي برنامج", "مشغّل", ">12<"]) {
      expect(html).toContain(text);
    }
    expect(html).not.toMatch(ARABIC_DIGITS);
  });

  it("says so when there is none yet", async () => {
    const { html } = await renderAt("/settings/workflows", "owner", "en", true);
    expect(html).toContain("No workflows yet");
  });

  it("shows a definition's steps with what was saved", async () => {
    const path = `/settings/workflows/${workflows[0]?.id}`;
    for (const [locale, texts] of [
      [
        "en",
        ["Version 12", "1. Create", "Who does it: Always the same person"],
      ],
      ["ar", ["الإصدار 12", "1. إنشاء", "من ينفّذها: الشخص نفسه دائمًا"]],
    ] as const) {
      const { html } = await renderAt(path, "admin", locale);
      for (const text of texts) expect(html).toContain(text);
      expect(html.match(/data-step="/g)).toHaveLength(4);
      expect(html).not.toMatch(ARABIC_DIGITS);
    }
  });

  it("tells four approvals apart by their own names, and says what they are", async () => {
    const path = `/settings/workflows/${workflows[0]?.id}`;
    for (const locale of ["en", "ar"] as const) {
      const { html } = await renderAt(path, "admin", locale, false, "named");
      const { t } = await createI18n(locale, []);
      const cards = html.split("data-step=").slice(1);
      const type = (key: string) => t(`app.workflow.step.${key}`);
      const [create, work, ...approvals] = cards as [string, string];
      // One without a name goes by its type's, said once.
      expect(create).toContain(`>1. ${type("create")}<`);
      expect(create).not.toContain("data-step-type");
      expect(work).toContain(`>2. ${WORK_NAME}<`);
      expect(work).toMatch(new RegExp(`data-step-type[^>]*>${type("work")}<`));
      expect(approvals).toHaveLength(4);
      approvals.forEach((card, index) => {
        expect(card).toContain(`>${index + 3}. ${APPROVALS[index]}<`);
        expect(card).toMatch(
          new RegExp(`data-step-type[^>]*>${type("approve")}<`),
        );
      });
    }
  });

  it("does not find a definition that is not there", async () => {
    const { html } = await renderAt(
      `/settings/workflows/${id("0fff")}`,
      "owner",
    );
    expect(html).toContain(">Page not found<");
  });
});

describe("the view of a definition", () => {
  const holding = (kept: Record<string, string>): Store => ({
    getItem: (key) => kept[key] ?? null,
    setItem: () => {},
    removeItem: () => {},
  });

  it("is the list until the person chooses the canvas on this device", () => {
    expect(readWorkflowView(undefined, "sara")).toBe("list");
    expect(readWorkflowView(holding({}), "sara")).toBe("list");
    const kept = holding({ [workflowViewKey("sara")]: "canvas" });
    expect(readWorkflowView(kept, "sara")).toBe("canvas");
    // Whoever else signs in here has a choice of their own.
    expect(readWorkflowView(kept, "omar")).toBe("list");
    const unknown = holding({ [workflowViewKey("sara")]: "table" });
    expect(readWorkflowView(unknown, "sara")).toBe("list");
  });
});

describe("the draft of a definition", () => {
  const draft = (...of: string[]) => of.map((type) => newStep(stepTypes, type));
  const input = (steps: readonly DraftStep[]) => toInput(stepTypes, steps);

  it("sends a saved definition back as it was", () => {
    for (const kind of ["complete", "named"] as const) {
      const { steps } = layoutWorkflow(kind);
      expect(input(draftOf(stepTypes, steps))).toEqual(steps);
    }
  });

  it("starts a step with the defaults, and leaves out what is not filled in", () => {
    const [step] = draft("studio/shoot");
    expect(step?.settings).toEqual({ days: "1", urgent: false });
    const settings = { label: "  ", notes: "", days: " 2.5 ", stray: "x" };
    expect(input([{ ...(step as DraftStep), settings }])[0]?.settings).toEqual({
      days: 2.5,
    });
    // Not a number: the server says so.
    expect(
      input([{ ...(step as DraftStep), settings: { days: "two" } }])[0]
        ?.settings,
    ).toEqual({ days: "two" });
  });

  it("sends a name without the space around it, and none for an empty one", () => {
    const [step] = draft("core/approve") as [DraftStep];
    expect(step.name).toBe("");
    const nameOf = (name: string) => input([{ ...step, name }])[0]?.name;
    expect(nameOf("  Facts ")).toBe("Facts");
    expect(nameOf("   ")).toBeNull();
    // What was pasted with characters that cannot be seen can be saved too.
    const pasted = nameOf("Facts\tcheck\u2028again \ud83d");
    expect(pasted).toBe("Facts check again \ufffd");
    const { body } = workflowRoutes.saveWorkflow.schema;
    const steps = input([{ ...step, name: "Facts\tcheck" }]);
    expect(body.safeParse({ steps }).success).toBe(true);
  });

  it("keeps the settings of a type that is gone", () => {
    const step = { ...newStep(stepTypes, "gone/step"), settings: { a: 1 } };
    expect(input([step])[0]?.settings).toEqual({ a: 1 });
  });

  it("sends no person for a step of the system", () => {
    const [copy] = draft("studio/copy");
    const performer = { ...(copy as DraftStep).performer, kind: "anyone" };
    expect(
      input([{ ...(copy as DraftStep), performer } as DraftStep])[0]?.performer,
    ).toBeNull();
  });

  it("adds a step at the end, or after another", () => {
    const steps = draft("core/create", "core/approve");
    const added = newStep(stepTypes, "studio/copy");
    const kinds = (of: readonly DraftStep[]) => of.map(({ type }) => type);
    expect(kinds(insertStep(steps, added))).toEqual([
      "core/create",
      "core/approve",
      "studio/copy",
    ]);
    expect(kinds(insertStep(steps, added, steps[0]?.key))).toEqual([
      "core/create",
      "studio/copy",
      "core/approve",
    ]);
  });

  it("moves steps, but never before the first, and the return follows", () => {
    const [create, shoot, copy, approve] = draft(
      CREATE,
      "studio/shoot",
      "studio/copy",
      APPROVE,
    ) as [DraftStep, DraftStep, DraftStep, DraftStep];
    const steps = [create, shoot, copy, { ...approve, returnTo: shoot.key }];
    const kinds = (of: readonly DraftStep[]) => of.map(({ type }) => type);
    expect(kinds(moveStep(steps, shoot.key, -1))).toEqual(kinds(steps));
    expect(kinds(moveStep(steps, create.key, 1))).toEqual(kinds(steps));
    expect(kinds(moveStep(steps, approve.key, 1))).toEqual(kinds(steps));
    const moved = moveStep(steps, shoot.key, 1);
    expect(kinds(moved)).toEqual([
      CREATE,
      "studio/copy",
      "studio/shoot",
      APPROVE,
    ]);
    expect(input(moved)[3]?.returnTo).toBe(3);
    // The step it returned to is gone: it has to be chosen again.
    expect(input(removeStep(steps, shoot.key))[2]?.returnTo).toBeNull();
  });
});

describe("what the server refuses", () => {
  const keys = Array.from({ length: 9 }, (_, index) => `s${index + 1}`);
  const refusal = (listed: WorkflowProblem[]) =>
    new ApiError(409, WORKFLOW_ERRORS.incomplete, {
      problems: listed,
    } as never);

  it("is put at its step and part", () => {
    const found = problemsIn(refusal(problems), keys);
    const parts = (key: string) => found?.get(key)?.map(({ part }) => part);
    expect(parts("s1")).toEqual(["step", "performer"]);
    expect(parts("s2")?.slice(2)).toEqual(
      problems.slice(4, 7).map(({ programmeId }) => `exception:${programmeId}`),
    );
    expect(parts("s3")).toEqual([
      "setting:label",
      "setting:days",
      "setting:place",
      "performer",
    ]);
    expect(parts("s5")).toEqual(["return"]);
    const left = withoutParts(found ?? new Map(), "s1", (p) => p === "step");
    expect(left.get("s1")).toHaveLength(1);
    expect(left.get("s2")).toHaveLength(5);
  });

  it("is nothing for any other failure", () => {
    expect(problemsIn(new Error("no"), keys)).toBeNull();
    expect(problemsIn(new ApiError(403, "error.permission.denied"), keys))
      // Its sentence is shown above the steps.
      .toBeNull();
  });

  it("has a sentence of its own for every code, in both languages", async () => {
    // The page with every problem names every code there is.
    const codes = [...new Set(problems.map(({ code }) => code))];
    expect(codes).toHaveLength(16);
    const all = [];
    for (const locale of ["en", "ar"] as const) {
      const { t } = await createI18n(locale, []);
      const general = t("app.error.general");
      for (const code of codes) {
        const sentence = problemText(t, { part: "step", code });
        expect(sentence).not.toBe(general);
        all.push(sentence);
      }
      for (const code of Object.values(WORKFLOW_ERRORS)) {
        expect(EXPLAINED_ERRORS).toContain(code);
        all.push(errorMessage(t, new ApiError(409, code)));
      }
    }
    expect(new Set(all).size).toBe(all.length);
  });
});
