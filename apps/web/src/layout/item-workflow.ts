// A made-up workflow on the item of layout.html (#173): the steps, people and
// notes are invented, and it moves as the server moves one, so a test can
// follow an item through it. The viewer may do every step, and manages the
// item's workspace.
import {
  type ItemWorkflow,
  type ItemWorkflowStep,
  WORKFLOW_STEP_ERRORS,
  type WorkflowExceptionInput,
  type WorkflowMoveEntry,
  type WorkflowMovePage,
  workflowRunRoutes,
} from "@mediaapp/shared";
import { ApiError } from "../api.ts";
import { layoutTeams } from "./teams.ts";

const id = (suffix: string) => `0198f2c4-7b8e-7a51-9b3c-2f4d6e8a${suffix}`;
const ME = id("0c10");
const HASSAN = id("0c20");
const NOOR = id("0c23");

const LONG_LINK = `https://example.test/${"northernstudio".repeat(12)}`;

const nightDesk = { name: layoutTeams(false)[0]?.name ?? "", archived: false };

const step = (
  position: number,
  type: string,
  name: string,
  performer: ItemWorkflowStep["performer"],
  fields: Partial<ItemWorkflowStep> = {},
): ItemWorkflowStep => ({
  position,
  type,
  moduleId: type.split("/")[0] ?? "",
  name,
  page: null,
  performer,
  returnTo: null,
  skipped: false,
  ...fields,
});

const shootAndApprove: ItemWorkflowStep[] = [
  step(1, "core/create", "app.workflow.step.create", {
    kind: "anyone",
    team: null,
    userId: null,
    active: true,
  }),
  step(
    2,
    "studio/shoot",
    "studio.steps.shoot",
    { kind: "team", team: nightDesk, userId: null, active: true },
    { page: "/studio/projects" },
  ),
  step(
    3,
    "core/approve",
    "app.workflow.step.approve",
    { kind: "assigned", team: nightDesk, userId: null, active: true },
    { returnTo: 2 },
  ),
];
const shootAgain = step(4, "studio/shoot", "studio.steps.shoot", {
  kind: "anyone",
  team: null,
  userId: null,
  active: true,
});
const copy = step(4, "studio/copy", "studio.steps.copy", null);

/**
 * Where it starts: at the shoot, which waits; at the approval, which waits or
 * is the viewer's; rejected; or at a last step that the system does, which
 * failed. That one fails without a reason when it is run again, and is done
 * the time after.
 */
export type WorkflowStart =
  "shoot" | "approval" | "mine" | "rejected" | "failed";

/**
 * With `trouble`, the viewer's first change fails: someone else was quicker
 * (`late`), or the server was not reached (`offline`).
 */
export function layoutItemWorkflow(
  start: WorkflowStart,
  trouble: string | null,
) {
  let ahead = trouble;
  let made = 0;
  let state: ItemWorkflow["state"] = "running";
  let position = start === "shoot" ? 2 : 3;
  let holder: string | null = start === "mine" ? ME : null;
  let end: ItemWorkflow["end"] = null;
  let passes = false;
  const steps = [...shootAndApprove, start === "failed" ? copy : shootAgain];
  let failure: { note: string | null } | null = null;
  /** Who finished each step last. */
  const did = new Map<number, string>([[1, HASSAN]]);
  /** The steps a manager let the item go past, the last time it was there. */
  const skipped = new Set<number>();
  const moves: WorkflowMoveEntry[] = [];
  const stepId = () => id(`1${String(moves.length).padStart(3, "0")}`);
  let open = stepId();

  const record = (
    action: WorkflowMoveEntry["action"],
    actorId: string | null,
    fields: Partial<WorkflowMoveEntry> = {},
  ) => {
    made += 1;
    moves.unshift({
      id: id(`2${String(made).padStart(3, "0")}`),
      at: new Date(Date.UTC(2026, 11, 20, 9, made)).toISOString(),
      position,
      action,
      actorId,
      userId: null,
      fromUserId: null,
      to: null,
      outcome: null,
      note: null,
      system: false,
      ...fields,
    });
  };

  const fail = (note: string | null) => {
    failure = { note };
    record("failed", null, { system: true, note });
  };

  const enter = (next: number) => {
    position = next;
    failure = null;
    holder = did.get(next) ?? null;
    open = stepId();
    if (holder !== null) record("assigned", null, { userId: holder });
  };

  const finish = (actorId: string, outcome: string, note: string | null) => {
    record("finished", actorId, { outcome, note });
    did.set(position, actorId);
    skipped.delete(position);
    if (position === 3 && outcome === "reject") {
      state = "rejected";
    } else if (position === 3 && outcome !== "approve") {
      passes = outcome === "approve_with_changes";
      enter(2);
      return;
    } else {
      let next = position + 1;
      if (next === 3 && passes) {
        passes = false;
        position = 3;
        record("passed", null);
        next = 4;
      }
      if (next <= steps.length) {
        enter(next);
        return;
      }
      state = "done";
    }
    holder = null;
    end = { at: moves[0]?.at ?? "", userId: actorId, system: false, note };
  };

  if (start !== "shoot") {
    // Another round before: taken, given back, returned and done again.
    position = 2;
    record("claimed", HASSAN);
    record("released", HASSAN);
    record("claimed", NOOR);
    finish(NOOR, "done", null);
    record("assigned", HASSAN, { userId: HASSAN });
    finish(HASSAN, "return", `صوّر المقدمة من جديد. المرجع: ${LONG_LINK}`);
    finish(
      NOOR,
      "cut_short",
      "Only one camera was free.\nThe rest is as asked.",
    );
    holder = start === "mine" ? ME : null;
    if (start === "failed") {
      finish(NOOR, "approve", null);
      fail(
        `The shelf “North” is full: 12 of 48 files are copied.\n${LONG_LINK}`,
      );
    }
    if (start === "rejected") {
      finish(HASSAN, "reject", `Another programme shows it. ${LONG_LINK}`);
    }
  }

  const except = (exception: WorkflowExceptionInput) => {
    const { reason: note } = exception;
    const stop = (as: "done" | "cancelled") => {
      state = as;
      holder = null;
      end = { at: moves[0]?.at ?? "", userId: ME, system: false, note };
    };
    switch (exception.kind) {
      case "give": {
        const { userId } = exception;
        record("reassigned", ME, { userId, fromUserId: holder, note });
        holder = userId;
        return;
      }
      case "skip": {
        const last = position === steps.length;
        record("skipped", ME, { to: last ? null : position + 1, note });
        skipped.add(position);
        if (last) stop("done");
        else enter(position + 1);
        return;
      }
      case "back":
        record("moved_back", ME, { to: exception.to, note });
        enter(exception.to);
        return;
      case "lift":
        record("lifted", ME, { to: exception.to, note });
        for (let past = position; past < exception.to; past++) {
          skipped.add(past);
        }
        state = "running";
        end = null;
        enter(exception.to);
        return;
      case "cancel":
        record("cancelled", ME, { note });
        stop("cancelled");
    }
  };

  const again = () => {
    const first = !moves.some(({ action }) => action === "run_again");
    record("run_again", ME);
    enter(position);
    if (first) {
      fail(null);
      return;
    }
    record("finished", null, { system: true, outcome: "copied" });
    state = "done";
    end = { at: moves[0]?.at ?? "", userId: null, system: true, note: null };
  };

  const mine = () => holder === ME;
  const outcomes = () =>
    position === 3
      ? ["approve", "approve_with_changes", "return", "reject"]
      : ["done", "cut_short"];

  const run = (): ItemWorkflow => ({
    id: id("1fff"),
    state,
    position,
    steps: steps.map((one) => ({
      ...one,
      skipped: skipped.has(one.position),
    })),
    exceptions:
      state === "running"
        ? {
            stepId: open,
            kinds: failure
              ? ["back", "skip", "cancel"]
              : position > 1
                ? ["give", "back", "skip", "cancel"]
                : ["give", "skip", "cancel"],
          }
        : state === "rejected"
          ? { stepId: open, kinds: ["lift"] }
          : null,
    end,
    step:
      state === "running"
        ? {
            id: open,
            position,
            type: steps[position - 1]?.type ?? "",
            holder: holder === null ? null : { userId: holder, active: true },
            failure,
            waits: failure
              ? "failed"
              : holder !== null
                ? null
                : position === 3
                  ? "not_chosen"
                  : "not_taken",
            actions: {
              claim: !failure && holder === null && position !== 3,
              release: mine(),
              assign: position === 3 ? [HASSAN, NOOR, ME] : null,
              finish: mine()
                ? outcomes().map((outcome) => ({
                    outcome,
                    needsNote: position === 3 && outcome !== "approve",
                  }))
                : [],
              again: failure !== null,
            },
          }
        : null,
  });

  /** The answer to a request about the workflow; undefined for any other. */
  return (
    route: unknown,
    input?: { params?: unknown; body?: unknown },
  ): unknown => {
    const r = workflowRunRoutes;
    if (route === r.getItemWorkflow) return { workflow: run() };
    if (route === r.listItemWorkflowHistory) {
      const page: WorkflowMovePage = { entries: [...moves], nextCursor: null };
      return page;
    }
    const changes: readonly unknown[] = [
      r.claimWorkflowStep,
      r.releaseWorkflowStep,
      r.assignWorkflowStep,
      r.finishWorkflowStep,
      r.runWorkflowStepAgain,
      r.makeWorkflowException,
    ];
    if (!changes.includes(route)) return undefined;
    if ((input?.params as { stepId: string }).stepId !== open) {
      throw new ApiError(409, WORKFLOW_STEP_ERRORS.finished);
    }
    if (ahead === "offline") {
      ahead = null;
      throw new ApiError(0, "error.network.unreachable");
    }
    if (ahead === "late") {
      ahead = null;
      const taken = holder === null;
      record(taken ? "claimed" : "assigned", HASSAN, { userId: HASSAN });
      holder = HASSAN;
      throw new ApiError(
        taken ? 409 : 403,
        WORKFLOW_STEP_ERRORS[taken ? "taken" : "notHolder"],
      );
    }
    const body = (input?.body ?? {}) as {
      userId?: string;
      outcome?: string;
      note?: string;
    };
    if (route === r.claimWorkflowStep) {
      holder = ME;
      record("claimed", ME);
    } else if (route === r.releaseWorkflowStep) {
      holder = null;
      record("released", ME);
    } else if (route === r.assignWorkflowStep) {
      holder = body.userId ?? null;
      record("assigned", ME, { userId: holder });
    } else if (route === r.runWorkflowStepAgain) {
      again();
    } else if (route === r.makeWorkflowException) {
      except(input?.body as WorkflowExceptionInput);
    } else {
      finish(ME, body.outcome ?? "", body.note ?? null);
    }
    return run();
  };
}
