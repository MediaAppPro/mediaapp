// Doing the steps of a running workflow (module contract, section 14; #173):
// taking a step, giving it back, naming who does it, finishing it, what a
// module reports about it, and a manager's exceptions. Each is one transaction
// that locks the run, checks who may do it, and writes a row of history.
import {
  ITEM_PERMISSIONS,
  type ItemWorkflow,
  type ItemWorkflowOpenStep,
  WORKFLOW_EVENTS,
  WORKFLOW_STEP_ERRORS,
  WORKSPACE_PERMISSIONS,
  type WorkflowExceptionInput,
  type WorkflowExceptionKind,
  type WorkflowMovePage,
  type WorkflowReport,
  type WorkflowRun,
  type WorkflowWait,
  workflowReport,
} from "@mediaapp/shared";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import type { PgUpdateSetSource } from "drizzle-orm/pg-core";
import type { Transaction } from "../db/client.ts";
import {
  type WORKFLOW_PERFORMERS,
  type WORKFLOW_RUN_STATES,
  type WorkflowMove,
  items,
  workflowHistory,
  workflowRunSteps,
  workflowRuns,
} from "../db/schema.ts";
import { CoreError } from "../errors.ts";
import { joinedTransaction, parseInput } from "../items/common.ts";
import { moduleEnabledIn } from "../modules/enabled.ts";
import type { ModuleContext, ModuleManifest } from "../modules/manifest.ts";
import { currentTransaction } from "../modules/outbox.ts";
import { workspaceGrants } from "../workspaces/access.ts";
import type { AvailableWorkflowStep } from "./catalog.ts";
import { emitWorkflowEvents } from "./events.ts";
import { holderActive, inTeam } from "./holders.ts";
import {
  tellOfEnd,
  tellOfFailure,
  tellOfSteps,
  tellOfTaking,
} from "./notify.ts";
import { enterSteps } from "./runs.ts";
import { FAILED_OUTCOME, WORK_STEP } from "./steps.ts";
import type { SystemStepJob } from "./system.ts";

const APPROVE = "core/approve";
const WITH_CHANGES = "approve_with_changes";

/**
 * Where the outcomes of an approval take the item, besides `approve`, which
 * goes on as any outcome does. Each needs a note.
 */
const APPROVAL_MOVES: ReadonlyMap<string, "back" | "rejected"> = new Map([
  [WITH_CHANGES, "back"],
  ["return", "back"],
  ["reject", "rejected"],
]);

/** The unfinished step of a run, as one person finds it. */
interface OpenStep {
  id: string;
  position: number;
  /** Its own name, if it has one. */
  name: string | null;
  type: string;
  /** For work outside the app: what its workflow says about it. */
  instructions: string | null;
  performer: (typeof WORKFLOW_PERFORMERS)[number] | null;
  team_id: string | null;
  /** Whether it could not be done, and waits for a manager. */
  failed: boolean;
  held: boolean;
  holder_id: string | null;
  /** Whether the holder can still do the step. */
  holder_active: boolean;
  /**
   * Whether the person may take the step while it waits. That they are still
   * a member is asked here too: the request read it before the transaction.
   */
  claimable: boolean;
  /** For an approval: the position of the step it returns to. */
  return_to: number | null;
}

/** The step the run `runId` is at, for `userId`; undefined once it ended. */
async function openStep(
  tx: Transaction,
  orgId: string,
  runId: string,
  userId: string | null,
): Promise<OpenStep | undefined> {
  const { rows } = await tx.execute<OpenStep & Record<string, unknown>>(
    sql`select o.id, o.position, s.name, s.step_type as type,
               case when s.step_type = ${WORK_STEP}
                 then nullif(s.settings->>'instructions', '')
               end as instructions, s.performer, s.team_id,
               s.return_to, o.state = 'failed' as failed,
               o.state = 'claimed' as held, o.assignee_id as holder_id,
               ${holderActive(orgId)} as holder_active,
               exists (
                 select 1 from core.membership m
                  where m.org_id = o.org_id and m.user_id = ${userId}
               ) and case s.performer
                 when 'anyone' then true
                 when 'team' then ${inTeam(orgId, sql`s.team_id`, userId)}
                 when 'person' then coalesce((
                   select p.user_id from core.workflow_step_people p
                    where p.org_id = s.org_id
                      and p.definition_id = s.definition_id
                      and p.version = s.version and p.position = s.position
                      and p.programme_id = i.programme_id
                 ), s.user_id) = ${userId}
                 else false
               end as claimable
          from core.workflow_run_steps o
          join core.workflow_runs r on r.org_id = o.org_id and r.id = o.run_id
          join core.items i on i.org_id = o.org_id and i.id = o.item_id
          join core.workflow_steps s
            on s.org_id = r.org_id and s.definition_id = r.definition_id
           and s.version = r.version and s.position = o.position
         where o.org_id = ${orgId} and o.run_id = ${runId}
           and o.finished_at is null`,
  );
  return rows[0];
}

/**
 * The steps of the run `runId` from `position` on, in order, and whether each
 * passes by itself: an approval that was last given with changes, which counts
 * for the one time the item reaches it again. Passing writes a row of its own,
 * so the approval is asked for after that.
 */
async function stepsFrom(
  tx: Transaction,
  orgId: string,
  runId: string,
  position: number,
): Promise<{ position: number; passes: boolean }[]> {
  const { rows } = await tx.execute<{ position: number; passes: boolean }>(
    sql`select s.position, coalesce(last.outcome = ${WITH_CHANGES}
                                    and s.step_type = ${APPROVE}, false) as passes
          from core.workflow_runs r
          join core.workflow_steps s
            on s.org_id = r.org_id and s.definition_id = r.definition_id
           and s.version = r.version and s.position >= ${position}
          left join lateral (
            select o.outcome from core.workflow_run_steps o
             where o.org_id = r.org_id and o.run_id = r.id
               and o.position = s.position
             order by o.entered_at desc limit 1
          ) last on true
         where r.org_id = ${orgId} and r.id = ${runId}
         order by s.position`,
  );
  return rows;
}

/** A step of the version a run is on, with who does it by name. */
interface RunStep {
  position: number;
  name: string | null;
  type: string;
  performer: (typeof WORKFLOW_PERFORMERS)[number] | null;
  team_name: string | null;
  team_archived: boolean;
  /** For a step that is always one person's: whose, and if a member still. */
  person_id: string | null;
  person_active: boolean;
  return_to: number | null;
  /** Whether a manager let the item go past it, the last time it was there. */
  skipped: boolean;
}

/** Every step of the version the run `runId` is on, in order. */
async function stepsOf(
  tx: Transaction,
  orgId: string,
  runId: string,
): Promise<RunStep[]> {
  const { rows } = await tx.execute<RunStep & Record<string, unknown>>(
    sql`select s.position, s.name, s.step_type as type, s.performer,
               s.return_to,
               t.name as team_name, t.archived_at is not null as team_archived,
               who.id as person_id,
               exists (
                 select 1 from core.membership m
                  where m.org_id = r.org_id and m.user_id = who.id
               ) as person_active,
               coalesce((
                 select o.state = 'skipped' and o.by_exception
                   from core.workflow_run_steps o
                  where o.org_id = r.org_id and o.run_id = r.id
                    and o.position = s.position
                  order by o.entered_at desc limit 1
               ), false) as skipped
          from core.workflow_runs r
          join core.items i on i.org_id = r.org_id and i.id = r.item_id
          join core.workflow_steps s
            on s.org_id = r.org_id and s.definition_id = r.definition_id
           and s.version = r.version
          left join core.team t on t.org_id = s.org_id and t.id = s.team_id
          left join core.workflow_step_people p
            on p.org_id = s.org_id and p.definition_id = s.definition_id
           and p.version = s.version and p.position = s.position
           and p.programme_id = i.programme_id
          cross join lateral (select coalesce(p.user_id, s.user_id) as id) who
         where r.org_id = ${orgId} and r.id = ${runId}
         order by s.position`,
  );
  return rows;
}

/** Why the step an item is at waits; the first reason that holds. */
function waitOf(
  step: OpenStep,
  of: RunStep | undefined,
  item: { trashed: boolean; moduleOff: boolean },
): WorkflowWait | null {
  if (item.trashed) return "trashed";
  if (step.failed) return "failed";
  if (item.moduleOff) return "module_off";
  if (step.held) return step.holder_active ? null : "person_gone";
  switch (step.performer) {
    case null:
      return null;
    case "assigned":
      return "not_chosen";
    case "person":
      return of?.person_active ? "not_taken" : "person_gone";
    default:
      return "not_taken";
  }
}

/** What a person may do with a step when it is nothing. */
const NO_ACTIONS: ItemWorkflowOpenStep["actions"] = {
  claim: false,
  release: false,
  assign: null,
  finish: [],
  again: false,
};

/** The moves of a workflow a page of its history holds. */
const HISTORY_PAGE = 50;

/**
 * The workflows of items, for the user of `ctx`, who must be able to open the
 * item. `available` gives the step types the organization can use now; it is
 * asked before a transaction opens.
 */
export function workflowRunsOf(
  ctx: ModuleContext,
  available: () => Promise<AvailableWorkflowStep[]>,
) {
  const orgId = ctx.org.id;

  const requireReader = async (): Promise<string> => {
    if (!ctx.user || !(await ctx.can(ITEM_PERMISSIONS.read))) {
      throw new CoreError("error.permission.denied", 403);
    }
    return ctx.user.id;
  };

  const viewOf = (
    run: { id: string; state: (typeof WORKFLOW_RUN_STATES)[number] },
    step: OpenStep | undefined,
  ): WorkflowRun => ({
    id: run.id,
    state: run.state,
    step: step
      ? {
          id: step.id,
          position: step.position,
          type: step.type,
          holder: step.held
            ? { userId: step.holder_id, active: step.holder_active }
            : null,
        }
      : null,
  });

  /**
   * The item `itemId`, which must be there, and its workflow: the last one it
   * started, or nulls.
   */
  const runOf = async (tx: Transaction, itemId: string) => {
    const [found] = await tx
      .select({
        homeId: items.workspaceId,
        trashedAt: items.trashedAt,
        id: workflowRuns.id,
        state: workflowRuns.state,
        position: workflowRuns.position,
        endedAt: workflowRuns.endedAt,
      })
      .from(items)
      .leftJoin(
        workflowRuns,
        and(
          eq(workflowRuns.orgId, items.orgId),
          eq(workflowRuns.itemId, items.id),
        ),
      )
      .where(and(eq(items.orgId, orgId), eq(items.id, itemId)))
      .orderBy(sql`${workflowRuns.startedAt} desc`)
      .limit(1);
    if (!found) throw new CoreError("error.item.not_found", 404, { itemId });
    return found;
  };

  /** Whether the user manages the item's home workspace. */
  const manages = async (tx: Transaction, homeId: string) => {
    const grants = await workspaceGrants(tx, orgId, homeId);
    return (
      grants !== undefined &&
      (grants.all ||
        grants.permissions.includes(WORKSPACE_PERMISSIONS.manageMembers))
    );
  };

  /** What the user may do with a step now, as the changes below check it. */
  const actionsOn = async (
    tx: Transaction,
    step: OpenStep,
    userId: string,
    homeId: string,
    type: AvailableWorkflowStep | undefined,
  ): Promise<ItemWorkflowOpenStep["actions"]> => {
    if (step.failed) {
      return { ...NO_ACTIONS, again: await manages(tx, homeId) };
    }
    const holds = step.held && step.holder_id === userId && step.holder_active;
    let assign: string[] | null = null;
    if (step.performer === "assigned" && (await manages(tx, homeId))) {
      const { rows } = await tx.execute<{ user_id: string }>(
        sql`select m.user_id from core.team_member m
              join core.team t
                on t.org_id = m.org_id and t.id = m.team_id
               and t.archived_at is null
             where m.org_id = ${orgId} and m.team_id = ${step.team_id}
             order by m.user_id`,
      );
      assign = rows.map((row) => row.user_id);
    }
    return {
      claim: step.claimable && !step.held,
      release: holds,
      assign,
      finish: holds
        ? (type?.step.outcomes ?? []).map((outcome) => ({
            outcome,
            needsNote: step.type === APPROVE && APPROVAL_MOVES.has(outcome),
          }))
        : [],
      again: false,
    };
  };

  /** The exceptions the user may make on a run, as `except` checks them. */
  const exceptionsOn = async (
    tx: Transaction,
    run: { id: string; state: string; position: number; homeId: string },
    open: OpenStep | undefined,
  ): Promise<ItemWorkflow["exceptions"]> => {
    const rejected = run.state === "rejected";
    if (!(open || rejected) || !(await manages(tx, run.homeId))) return null;
    if (open) {
      const kinds: WorkflowExceptionKind[] = ["skip", "cancel"];
      if (open.position > 1) kinds.unshift("back");
      if (open.performer !== null && !open.failed) kinds.unshift("give");
      return { stepId: open.id, kinds };
    }
    const stepId = await lastStep(tx, run.id, run.position);
    return stepId === undefined ? null : { stepId, kinds: ["lift"] };
  };

  /** The step at `position` of a run, as the item was there last. */
  const lastStep = async (tx: Transaction, runId: string, position: number) => {
    const [last] = await tx
      .select({ id: workflowRunSteps.id })
      .from(workflowRunSteps)
      .where(
        and(
          eq(workflowRunSteps.orgId, orgId),
          eq(workflowRunSteps.runId, runId),
          eq(workflowRunSteps.position, position),
        ),
      )
      .orderBy(desc(workflowRunSteps.enteredAt))
      .limit(1);
    return last?.id;
  };

  /** Who ended a run, and what they wrote. */
  const endOf = async (tx: Transaction, runId: string) => {
    const [last] = await tx
      .select({
        userId: workflowHistory.actorId,
        note: sql<string | null>`${workflowHistory.details}->>'note'`,
        system: sql<boolean>`coalesce((${workflowHistory.details}->>'system')::boolean, false)`,
      })
      .from(workflowHistory)
      .where(
        and(
          eq(workflowHistory.orgId, orgId),
          eq(workflowHistory.runId, runId),
          inArray(workflowHistory.action, ["finished", "skipped", "cancelled"]),
        ),
      )
      .orderBy(desc(workflowHistory.seq))
      .limit(1);
    if (last) return last;
    // A workflow of "create" alone: done as the item was created.
    const [created] = await tx
      .select({ userId: workflowRunSteps.assigneeId })
      .from(workflowRunSteps)
      .where(
        and(
          eq(workflowRunSteps.orgId, orgId),
          eq(workflowRunSteps.runId, runId),
        ),
      )
      .limit(1);
    return { userId: created?.userId ?? null, note: null, system: false };
  };

  /** Why the step a run is at has failed. */
  const failureOf = async (tx: Transaction, runId: string) => {
    const [last] = await tx
      .select({
        note: sql<string | null>`${workflowHistory.details}->>'note'`,
      })
      .from(workflowHistory)
      .where(
        and(
          eq(workflowHistory.orgId, orgId),
          eq(workflowHistory.runId, runId),
          eq(workflowHistory.action, "failed"),
        ),
      )
      .orderBy(desc(workflowHistory.seq))
      .limit(1);
    return { note: last?.note ?? null };
  };

  /** What a change is about: the item and its run, which is locked. */
  interface Locked {
    tx: Transaction;
    /** Who makes it; null when no person does. */
    userId: string | null;
    itemId: string;
    homeId: string;
    run: {
      id: string;
      state: (typeof WORKFLOW_RUN_STATES)[number];
      position: number;
    };
  }

  /** The same with the step the item is at. */
  interface Place extends Locked {
    step: OpenStep;
    /** Changes the step and records the move, by the user. */
    write: (
      values: PgUpdateSetSource<typeof workflowRunSteps>,
      move: WorkflowMove,
    ) => Promise<void>;
  }

  const moveRun = (
    tx: Transaction,
    runId: string,
    values: PgUpdateSetSource<typeof workflowRuns>,
  ) =>
    tx
      .update(workflowRuns)
      .set(values)
      .where(and(eq(workflowRuns.orgId, orgId), eq(workflowRuns.id, runId)));

  const record = (
    { tx, userId, itemId, run }: Locked,
    position: number,
    move: WorkflowMove,
  ) =>
    tx.insert(workflowHistory).values({
      orgId,
      runId: run.id,
      itemId,
      position,
      actorId: userId,
      ...move,
    });

  const readRun = (tx: Transaction, runId: string) =>
    tx
      .select({
        id: workflowRuns.id,
        state: workflowRuns.state,
        position: workflowRuns.position,
      })
      .from(workflowRuns)
      .where(and(eq(workflowRuns.orgId, orgId), eq(workflowRuns.id, runId)));

  /**
   * Locks the run that has the step `stepId` of an item, for a change by
   * `userId`. The item is locked first, as a change of the item does, so its
   * programme, home workspace and trash stay as read.
   */
  const lock = async (
    tx: Transaction,
    userId: string | null,
    itemId: string,
    stepId: string,
  ): Promise<Locked> => {
    const [item] = await tx
      .select({ homeId: items.workspaceId, trashedAt: items.trashedAt })
      .from(items)
      .where(and(eq(items.orgId, orgId), eq(items.id, itemId)))
      .for("share");
    if (!item) throw new CoreError("error.item.not_found", 404, { itemId });
    if (item.trashedAt) {
      throw new CoreError("error.item.trashed", 409, { itemId });
    }
    const [named] = await tx
      .select({ runId: workflowRunSteps.runId })
      .from(workflowRunSteps)
      .where(
        and(
          eq(workflowRunSteps.orgId, orgId),
          eq(workflowRunSteps.id, stepId),
          eq(workflowRunSteps.itemId, itemId),
        ),
      );
    if (!named) throw new CoreError(WORKFLOW_STEP_ERRORS.notFound, 404);
    // One change of a run at a time. What it is now is read after the lock.
    // The policy lets only a run that can change be locked.
    const [run] = await readRun(tx, named.runId).for("update");
    if (!run) throw new CoreError(WORKFLOW_STEP_ERRORS.notRunning, 409);
    return { tx, userId, itemId, homeId: item.homeId, run };
  };

  /**
   * Runs `work` on the run that has the step `stepId` of an item, locked, in a
   * transaction of its own, and answers with the workflow after it.
   */
  const locked = async (
    itemId: string,
    stepId: string,
    work: (place: Locked) => Promise<void>,
  ): Promise<WorkflowRun> => {
    const userId = await requireReader();
    return ctx.db.tx(async (tx) => {
      const place = await lock(tx, userId, itemId, stepId);
      await work(place);
      const [after] = await readRun(tx, place.run.id);
      if (!after) throw new Error("A run does not go while it is locked.");
      return viewOf(after, await openStep(tx, orgId, after.id, userId));
    });
  };

  /** The step `step` that a locked run is at, to be changed. */
  const placeAt = (place: Locked, step: OpenStep): Place => ({
    ...place,
    step,
    async write(values, move) {
      await place.tx
        .update(workflowRunSteps)
        .set(values)
        .where(
          and(
            eq(workflowRunSteps.orgId, orgId),
            eq(workflowRunSteps.id, step.id),
          ),
        );
      await record(place, step.position, move);
    },
  });

  /** Runs `work` on the step `stepId`, which the item must be at. */
  const atStep = async (
    place: Locked,
    stepId: string,
    work: (place: Place) => Promise<void>,
  ): Promise<void> => {
    const { tx, userId, run } = place;
    if (run.state !== "running") {
      throw new CoreError(WORKFLOW_STEP_ERRORS.notRunning, 409);
    }
    const step = await openStep(tx, orgId, run.id, userId);
    if (step?.id !== stepId) {
      throw new CoreError(WORKFLOW_STEP_ERRORS.finished, 409);
    }
    await work(placeAt(place, step));
  };

  /** The same, unless the step has failed: a manager has to act on it then. */
  const atWork = (
    place: Locked,
    stepId: string,
    work: (place: Place) => Promise<void>,
  ): Promise<void> =>
    atStep(place, stepId, async (at) => {
      if (at.step.failed) {
        throw new CoreError(WORKFLOW_STEP_ERRORS.stepFailed, 409);
      }
      await work(at);
    });

  const change = (
    itemId: string,
    stepId: string,
    work: (place: Place) => Promise<void>,
  ): Promise<WorkflowRun> =>
    locked(itemId, stepId, (place) => atWork(place, stepId, work));

  /** Tells whoever the step the item is at waits for. */
  const tellOfStep = ({ tx, userId, run }: Locked, returned?: string) =>
    tellOfSteps(tx, orgId, userId, [run.id], returned);

  /**
   * Puts the item at the step at `position`, whatever that step is, and tells
   * whoever it waits for; `returned` is the note of a move back.
   */
  const enter = async (place: Locked, position: number, returned?: string) => {
    const { tx, userId, run } = place;
    await moveRun(tx, run.id, { state: "running", position, endedAt: null });
    await enterSteps(tx, orgId, userId, [run.id]);
    await tellOfStep(place, returned);
  };

  /** Ends the workflow, and tells whoever created the item. */
  const end = async (
    { tx, userId, itemId, homeId, run }: Locked,
    state: "done" | "rejected" | "cancelled",
    { note, position }: { note?: string; position?: number } = {},
  ) => {
    await moveRun(tx, run.id, {
      state,
      ...(position === undefined ? {} : { position }),
      endedAt: sql`now()`,
    });
    await emitWorkflowEvents(tx, orgId, userId, [
      { name: WORKFLOW_EVENTS.runEnded, homeId, payload: { itemId, state } },
    ]);
    await tellOfEnd(tx, orgId, userId, run.id, state, note);
  };

  /**
   * The way on from the step at `position`: the approvals there that pass by
   * themselves, and the step after them, if one is left.
   */
  const wayFrom = async ({ tx, run }: Locked, position: number) => {
    const ahead = await stepsFrom(tx, orgId, run.id, position);
    const next = ahead.find(({ passes }) => !passes)?.position;
    const passed = ahead
      .map((one) => one.position)
      .filter((one) => next === undefined || one < next);
    return { next, passed };
  };

  /**
   * Takes the run along a way, past each approval that passes by itself. With
   * no step left there, the workflow is done. `returned` is the note of a move
   * back.
   */
  const follow = async (
    place: Place,
    { next, passed }: Awaited<ReturnType<typeof wayFrom>>,
    returned?: string,
  ): Promise<void> => {
    const { tx, run, itemId, step } = place;
    if (passed.length > 0) {
      const at = passed.map((position) => ({
        orgId,
        runId: run.id,
        itemId,
        position,
      }));
      await tx.insert(workflowRunSteps).values(
        at.map((one) => ({
          ...one,
          state: "skipped" as const,
          finishedAt: sql`now()`,
        })),
      );
      await tx
        .insert(workflowHistory)
        .values(at.map((one) => ({ ...one, action: "passed" as const })));
    }
    if (next !== undefined) {
      await enter(place, next, returned);
      return;
    }
    await end(place, "done", { position: passed.at(-1) ?? step.position });
  };

  const goTo = async (
    place: Place,
    position: number,
    returned?: string,
  ): Promise<void> => follow(place, await wayFrom(place, position), returned);

  const requireManager = async ({ tx, homeId }: Locked) => {
    if (!(await manages(tx, homeId))) {
      throw new CoreError(WORKFLOW_STEP_ERRORS.notManager, 403);
    }
  };

  const moveNotAllowed = () =>
    new CoreError(WORKFLOW_STEP_ERRORS.moveNotAllowed, 409);

  /** Makes an exception on the step a running workflow is at. */
  const exceptAt = async (
    place: Place,
    exception: Exclude<WorkflowExceptionInput, { kind: "lift" }>,
  ): Promise<void> => {
    const { tx, userId: managerId, run, step, write } = place;
    const { reason: note } = exception;
    const left = { finishedAt: sql`now()`, byException: true };
    /** Tells whoever has the step that they no longer do. */
    const tellHolder = async () => {
      if (!step.held || !step.holder_active || !step.holder_id) return;
      await tellOfTaking(tx, orgId, managerId, run.id, {
        userId: step.holder_id,
        step,
        reason: note,
      });
    };
    switch (exception.kind) {
      case "give": {
        const { userId } = exception;
        if (step.performer === null) {
          throw new CoreError(WORKFLOW_STEP_ERRORS.noPerson, 409);
        }
        if (step.failed) {
          throw new CoreError(WORKFLOW_STEP_ERRORS.stepFailed, 409);
        }
        // Every member can open every item, as `core.item_visible()` says.
        const { rows } = await tx.execute(
          sql`select 1 from core.membership
               where org_id = ${orgId} and user_id = ${userId}`,
        );
        if (rows.length === 0) {
          throw new CoreError(WORKFLOW_STEP_ERRORS.cannotOpen, 409);
        }
        if (step.held && step.holder_active && step.holder_id === userId) {
          return;
        }
        await write(
          { state: "claimed", assigneeId: userId, byException: true },
          {
            action: "reassigned",
            details: {
              userId,
              ...(step.holder_id ? { from: step.holder_id } : {}),
              note,
            },
          },
        );
        await tellHolder();
        await tellOfStep(place);
        return;
      }
      case "skip": {
        const way = await wayFrom(place, step.position + 1);
        await write(
          { state: "skipped", ...left },
          {
            action: "skipped",
            details: {
              ...(way.next === undefined ? {} : { to: way.next }),
              note,
            },
          },
        );
        await tellHolder();
        await follow(place, way);
        return;
      }
      case "back": {
        const { to } = exception;
        if (to >= step.position) throw moveNotAllowed();
        await write(
          { state: "returned", ...left },
          { action: "moved_back", details: { to, note } },
        );
        await tellHolder();
        await enter(place, to, note);
        return;
      }
      case "cancel":
        await write(
          { state: "cancelled", ...left },
          { action: "cancelled", details: { note } },
        );
        await tellHolder();
        await end(place, "cancelled", { note });
    }
  };

  /**
   * Lifts the rejection at the step `stepId` and puts the item at the step at
   * `to`. The steps it then goes past, the rejected one first, are skipped.
   */
  const lift = async (
    place: Locked,
    stepId: string,
    { to, reason: note }: { to: number; reason: string },
  ): Promise<void> => {
    const { tx, itemId, run } = place;
    if (
      run.state !== "rejected" ||
      (await lastStep(tx, run.id, run.position)) !== stepId
    ) {
      throw new CoreError(WORKFLOW_STEP_ERRORS.notRejected, 409);
    }
    const steps = await stepsFrom(tx, orgId, run.id, 1);
    if (!steps.some(({ position }) => position === to)) throw moveNotAllowed();
    const past = steps.filter(
      ({ position }) => position >= run.position && position < to,
    );
    if (past.length > 0) {
      await tx.insert(workflowRunSteps).values(
        past.map(({ position }) => ({
          orgId,
          runId: run.id,
          itemId,
          position,
          state: "skipped" as const,
          byException: true,
          finishedAt: sql`now()`,
        })),
      );
    }
    await record(place, run.position, {
      action: "lifted",
      details: { to, note },
    });
    await enter(place, to);
  };

  /** Someone who can no longer do the step holds nothing. */
  const requireHolder = ({ step, userId }: Place) => {
    if (!step.held || step.holder_id !== userId || !step.holder_active) {
      throw new CoreError(WORKFLOW_STEP_ERRORS.notHolder, 403);
    }
  };

  /** What the history adds to a step the system did. */
  const bySystem = ({ step }: Place) =>
    step.performer === null ? { system: true as const } : {};

  /**
   * Finishes a step with an outcome its type has, and takes the item where
   * that leads.
   */
  const complete = async (
    place: Place,
    outcome: string,
    note: string,
  ): Promise<void> => {
    const { tx, userId, itemId, homeId, step, write } = place;
    // Only core's: a module's step may have an outcome of the same name.
    const move =
      step.type === APPROVE ? APPROVAL_MOVES.get(outcome) : undefined;
    if (move && !note) {
      throw new CoreError(WORKFLOW_STEP_ERRORS.noteRequired, 400, { outcome });
    }
    await write(
      { state: "done", outcome, finishedAt: sql`now()` },
      {
        action: "finished",
        details: { outcome, ...(note ? { note } : {}), ...bySystem(place) },
      },
    );
    await emitWorkflowEvents(tx, orgId, userId, [
      {
        name: WORKFLOW_EVENTS.stepFinished,
        homeId,
        payload: {
          itemId,
          stepId: step.id,
          stepType: step.type,
          position: step.position,
          outcome,
        },
      },
    ]);
    if (move === "rejected") {
      await end(place, "rejected", { note });
    } else if (move === "back") {
      if (step.return_to === null) {
        throw new Error("A saved approval names the step it returns to.");
      }
      await goTo(place, step.return_to, note);
    } else {
      await goTo(place, step.position + 1);
    }
  };

  /** Marks a step as failed, where the item then waits for a manager. */
  const fail = async (place: Place, note?: string): Promise<void> => {
    const { tx, run, write } = place;
    await write(
      { state: "failed" },
      {
        action: "failed",
        details: { ...(note ? { note } : {}), ...bySystem(place) },
      },
    );
    await tellOfFailure(tx, orgId, run.id, note);
  };

  return {
    /**
     * The item's workflow, or null when it has none: its steps, the one the
     * item is at with why it waits and what the user may do, and how it ended.
     */
    async get(itemId: string): Promise<ItemWorkflow | null> {
      const userId = await requireReader();
      const types = await available();
      return ctx.db.tx(async (tx) => {
        const found = await runOf(tx, itemId);
        const { id, state, position, endedAt } = found;
        if (id === null || state === null || position === null) return null;
        const typeOf = (name: string) =>
          types.find(({ type }) => type === name);
        const steps = await stepsOf(tx, orgId, id);
        const open = await openStep(tx, orgId, id, userId);
        const view = viewOf({ id, state }, open);
        const trashed = found.trashedAt !== null;
        const type = open && typeOf(open.type);
        return {
          ...view,
          // The step was read after the run, which may have moved in between.
          position: open?.position ?? position,
          step:
            open && view.step
              ? {
                  ...view.step,
                  waits: waitOf(
                    open,
                    steps.find((step) => step.position === open.position),
                    { trashed, moduleOff: type === undefined },
                  ),
                  // For who has it, and who can take it while nobody has.
                  instructions: (
                    open.held
                      ? open.holder_active && open.holder_id === userId
                      : open.claimable
                  )
                    ? open.instructions
                    : null,
                  failure: open.failed ? await failureOf(tx, id) : null,
                  actions: trashed
                    ? NO_ACTIONS
                    : await actionsOn(tx, open, userId, found.homeId, type),
                }
              : null,
          steps: steps.map((step) => {
            const declared = typeOf(step.type);
            return {
              position: step.position,
              ownName: step.name,
              type: step.type,
              moduleId: step.type.slice(0, step.type.indexOf("/")),
              name: declared?.step.name ?? null,
              page: declared?.step.page ?? null,
              performer:
                step.performer === null
                  ? null
                  : {
                      kind: step.performer,
                      team:
                        step.team_name === null
                          ? null
                          : {
                              name: step.team_name,
                              archived: step.team_archived,
                            },
                      userId: step.person_id,
                      active: step.person_id === null || step.person_active,
                    },
              returnTo: step.return_to,
              skipped: step.skipped,
            };
          }),
          exceptions: trashed
            ? null
            : await exceptionsOn(
                tx,
                { id, state, position, homeId: found.homeId },
                open,
              ),
          end:
            endedAt === null
              ? null
              : { at: endedAt.toISOString(), ...(await endOf(tx, id)) },
        };
      });
    },

    /**
     * A page of the moves of the item's workflow, newest first: those before
     * the move `cursor`, or the newest.
     */
    async history(itemId: string, cursor?: string): Promise<WorkflowMovePage> {
      await requireReader();
      const rows = await ctx.db.tx(async (tx) => {
        const { id } = await runOf(tx, itemId);
        if (id === null) return [];
        return tx
          .select()
          .from(workflowHistory)
          .where(
            and(
              eq(workflowHistory.orgId, orgId),
              eq(workflowHistory.runId, id),
              cursor === undefined
                ? undefined
                : sql`${workflowHistory.seq} < (
                    select c.seq from core.workflow_history c
                     where c.org_id = ${orgId} and c.run_id = ${id}
                       and c.id = ${cursor})`,
            ),
          )
          .orderBy(desc(workflowHistory.seq))
          .limit(HISTORY_PAGE + 1);
      });
      const page = rows.slice(0, HISTORY_PAGE);
      const text = (value: unknown) =>
        typeof value === "string" ? value : null;
      const place = (value: unknown) =>
        typeof value === "number" ? value : null;
      return {
        entries: page.map(({ id, at, position, action, actorId, details }) => ({
          id,
          at: at.toISOString(),
          position,
          action,
          actorId,
          userId: text(details["userId"]),
          fromUserId: text(details["from"]),
          to: place(details["to"]),
          system: details["system"] === true,
          outcome: text(details["outcome"]),
          note: text(details["note"]),
        })),
        nextCursor:
          rows.length > HISTORY_PAGE ? (page.at(-1)?.id ?? null) : null,
      };
    },

    /**
     * Takes a step that waits: a member of its team, anyone for a step that
     * anyone does, or the person it always goes to, who may have given it
     * back.
     */
    claim: (itemId: string, stepId: string): Promise<WorkflowRun> =>
      change(itemId, stepId, async ({ step, userId, write }) => {
        if (!step.claimable) {
          throw new CoreError(WORKFLOW_STEP_ERRORS.claimNotAllowed, 403);
        }
        if (step.held) throw new CoreError(WORKFLOW_STEP_ERRORS.taken, 409);
        await write(
          { state: "claimed", assigneeId: userId },
          { action: "claimed" },
        );
      }),

    /** Gives back the step the user holds. */
    release: (itemId: string, stepId: string): Promise<WorkflowRun> =>
      change(itemId, stepId, async (place) => {
        requireHolder(place);
        await place.write(
          { state: "waiting", assigneeId: null, byException: false },
          { action: "released" },
        );
        await tellOfStep(place);
      }),

    /**
     * Gives a step whose person a manager chooses to `assigneeId`, a member
     * of its team, in place of whoever holds it. For the managers of the
     * item's home workspace, who hold `workspace.members.manage` there.
     */
    assign: (
      itemId: string,
      stepId: string,
      assigneeId: string,
    ): Promise<WorkflowRun> =>
      change(itemId, stepId, async (place) => {
        const { tx, step, write } = place;
        await requireManager(place);
        if (step.performer !== "assigned") {
          throw new CoreError(WORKFLOW_STEP_ERRORS.assignNotAllowed, 409);
        }
        const { rows } = await tx.execute<{ member: boolean }>(
          sql`select ${inTeam(orgId, step.team_id, assigneeId)} as member`,
        );
        if (!rows[0]?.member) {
          throw new CoreError(WORKFLOW_STEP_ERRORS.notInTeam, 409);
        }
        if (step.held && step.holder_id === assigneeId) return;
        await write(
          { state: "claimed", assigneeId, byException: false },
          {
            action: "assigned",
            details: {
              userId: assigneeId,
              ...(step.holder_id ? { from: step.holder_id } : {}),
            },
          },
        );
        await tellOfStep(place);
      }),

    /**
     * Finishes the step the user holds with `outcome`, one its step type
     * declares. The next step waits, or the workflow is done. An approval can
     * also send the item back to the step its definition names, or end the
     * workflow as rejected; `note` then says why.
     */
    async finish(
      itemId: string,
      stepId: string,
      outcome: string,
      note = "",
    ): Promise<WorkflowRun> {
      const types = await available();
      return change(itemId, stepId, async (place) => {
        requireHolder(place);
        const { step } = place;
        const declared = types.find(({ type }) => type === step.type)?.step;
        if (!declared?.outcomes.includes(outcome)) {
          throw new CoreError(WORKFLOW_STEP_ERRORS.outcomeUnknown, 409, {
            outcome,
          });
        }
        await complete(place, outcome, note);
      });
    },

    /**
     * What the module `module` reports about a step of one of its own types
     * (`ctx.workflows.report`): one of the type's outcomes, or `failed` with
     * the reason. A step a person performs is reported for that person, who
     * must hold it, as for `finish`. Runs in `joined`, the module's own
     * transaction, when it is given.
     */
    async report(
      module: Pick<ModuleManifest, "id" | "workflowSteps">,
      input: WorkflowReport,
      joined?: object,
    ): Promise<void> {
      const { id: moduleId } = module;
      const call = "ctx.workflows.report";
      const own = joinedTransaction(ctx, joined, call);
      if (!own && currentTransaction(orgId)) {
        throw new Error(
          `${call} must be given the transaction when it is called inside ctx.db.tx`,
        );
      }
      const report = parseInput(workflowReport, input);
      const { itemId, stepId, outcome, note = "" } = report;
      if (ctx.user && report.userId && report.userId !== ctx.user.id) {
        throw new Error(`${call} in a request reports for the request's user`);
      }
      if (ctx.user) await requireReader();
      const userId = ctx.user?.id ?? report.userId ?? null;
      const work = async (tx: Transaction) => {
        if (!(await moduleEnabledIn(tx, orgId, moduleId))) {
          throw new CoreError("error.module.disabled", 403, { moduleId });
        }
        const place = await lock(tx, userId, itemId, stepId);
        await atWork(place, stepId, async (at) => {
          const { step } = at;
          const declared = module.workflowSteps?.find(
            ({ id }) => `${moduleId}/${id}` === step.type,
          );
          if (!declared) {
            throw new CoreError(WORKFLOW_STEP_ERRORS.notDeclared, 403, {
              type: step.type,
            });
          }
          const system = step.performer === null;
          if (!system) requireHolder(at);
          // Whoever's request it is, a step of the system is nobody's move.
          const done = system ? placeAt({ ...place, userId: null }, step) : at;
          if (outcome === FAILED_OUTCOME) {
            if (!note) {
              throw new CoreError(WORKFLOW_STEP_ERRORS.noteRequired, 400, {
                outcome,
              });
            }
            await fail(done, note);
            return;
          }
          if (!declared.outcomes.includes(outcome)) {
            throw new CoreError(WORKFLOW_STEP_ERRORS.outcomeUnknown, 409, {
              outcome,
            });
          }
          await complete(done, outcome, note);
        });
      };
      await (own ? work(own) : ctx.db.tx(work));
    },

    /**
     * Marks a step of the system as failed, without a reason, once its module
     * has thrown for the last time. Nothing changes when the step is past
     * that, or when it is told of again: its module is off, or the item is in
     * the trash.
     */
    async giveUp({ moduleId, itemId, stepId }: SystemStepJob): Promise<void> {
      try {
        await ctx.db.tx(async (tx) => {
          const place = await lock(tx, null, itemId, stepId);
          await atWork(place, stepId, async (at) => {
            if (await moduleEnabledIn(tx, orgId, moduleId, { lock: true })) {
              await fail(at);
            }
          });
        });
      } catch (error) {
        if (!(error instanceof CoreError) || error.status >= 500) throw error;
      }
    },

    /**
     * Starts a step that failed once more, as if the item had just reached
     * it. For the managers of the item's home workspace, as `assign`.
     */
    again: (itemId: string, stepId: string): Promise<WorkflowRun> =>
      locked(itemId, stepId, async (place) => {
        await requireManager(place);
        await atStep(place, stepId, async (at) => {
          if (!at.step.failed) {
            throw new CoreError(WORKFLOW_STEP_ERRORS.notFailed, 409);
          }
          await at.write({ finishedAt: sql`now()` }, { action: "run_again" });
          await enter(at, at.step.position);
        });
      }),

    /**
     * Makes an exception on the step `stepId`, the one the item is at or was
     * rejected at. For the managers of the item's home workspace, as `assign`.
     */
    except: (
      itemId: string,
      stepId: string,
      exception: WorkflowExceptionInput,
    ): Promise<WorkflowRun> =>
      locked(itemId, stepId, async (place) => {
        await requireManager(place);
        if (exception.kind === "lift") await lift(place, stepId, exception);
        else {
          await atStep(place, stepId, (at) => exceptAt(at, exception));
        }
      }),
  };
}
