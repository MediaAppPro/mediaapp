// Doing the steps of a running workflow (module contract, section 14; #173):
// taking a step, giving it back, naming who does it, and finishing it. Each
// is one transaction that locks the run, checks who may do it, and writes a
// row of history.
import {
  ITEM_PERMISSIONS,
  WORKFLOW_STEP_ERRORS,
  WORKSPACE_PERMISSIONS,
  type WorkflowRun,
} from "@mediaapp/shared";
import { and, eq, sql } from "drizzle-orm";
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
import type { ModuleContext } from "../modules/manifest.ts";
import { workspaceGrants } from "../workspaces/access.ts";
import type { AvailableWorkflowStep } from "./catalog.ts";
import { enterSteps, inTeam } from "./runs.ts";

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
  type: string;
  performer: (typeof WORKFLOW_PERFORMERS)[number] | null;
  team_id: string | null;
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
  userId: string,
): Promise<OpenStep | undefined> {
  const { rows } = await tx.execute<OpenStep & Record<string, unknown>>(
    sql`select o.id, o.position, s.step_type as type, s.performer, s.team_id,
               s.return_to, o.state = 'claimed' as held, o.assignee_id as holder_id,
               case when s.team_id is null
                    then exists (
                      select 1 from core.membership m
                       where m.org_id = o.org_id and m.user_id = o.assignee_id)
                    else ${inTeam(orgId, sql`s.team_id`, sql`o.assignee_id`)}
               end as holder_active,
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

  const viewOf = async (
    tx: Transaction,
    run: { id: string; state: (typeof WORKFLOW_RUN_STATES)[number] },
    userId: string,
  ): Promise<WorkflowRun> => {
    const step = await openStep(tx, orgId, run.id, userId);
    return {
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
    };
  };

  /** What a change is about: the item, its run and the step it is at. */
  interface Place {
    tx: Transaction;
    userId: string;
    itemId: string;
    homeId: string;
    runId: string;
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

  /**
   * Runs `work` on the step `stepId` of an item, with the run locked, and
   * answers with the workflow after it. The item is locked first, as a change
   * of the item does, so its programme, home workspace and trash stay as read.
   */
  const change = async (
    itemId: string,
    stepId: string,
    work: (place: Place) => Promise<void>,
  ): Promise<WorkflowRun> => {
    const userId = await requireReader();
    return ctx.db.tx(async (tx) => {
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
      const { runId } = named;
      const ofRun = and(
        eq(workflowRuns.orgId, orgId),
        eq(workflowRuns.id, runId),
      );
      // One change of a run at a time. What it is now is read after the lock.
      const [run] = await tx
        .select({ id: workflowRuns.id })
        .from(workflowRuns)
        .where(and(ofRun, eq(workflowRuns.state, "running")))
        .for("update");
      if (!run) throw new CoreError(WORKFLOW_STEP_ERRORS.notRunning, 409);
      const step = await openStep(tx, orgId, runId, userId);
      if (step?.id !== stepId) {
        throw new CoreError(WORKFLOW_STEP_ERRORS.finished, 409);
      }

      await work({
        tx,
        userId,
        itemId,
        homeId: item.homeId,
        runId,
        step,
        async write(values, move) {
          await tx
            .update(workflowRunSteps)
            .set(values)
            .where(
              and(
                eq(workflowRunSteps.orgId, orgId),
                eq(workflowRunSteps.id, stepId),
              ),
            );
          await tx.insert(workflowHistory).values({
            orgId,
            runId,
            itemId,
            position: step.position,
            actorId: userId,
            ...move,
          });
        },
      });

      const [after] = await tx
        .select({ id: workflowRuns.id, state: workflowRuns.state })
        .from(workflowRuns)
        .where(ofRun);
      if (!after) throw new Error("A run does not go while it is locked.");
      return viewOf(tx, after, userId);
    });
  };

  /**
   * Takes the run to the step at `position`, past each approval that passes by
   * itself. With no step left there, the workflow is done.
   */
  const goTo = async (
    { tx, runId, itemId, step }: Place,
    position: number,
  ): Promise<void> => {
    const ahead = await stepsFrom(tx, orgId, runId, position);
    const next = ahead.find(({ passes }) => !passes)?.position;
    const passed = ahead.filter(
      (one) => next === undefined || one.position < next,
    );
    if (passed.length > 0) {
      const at = passed.map((one) => ({
        orgId,
        runId,
        itemId,
        position: one.position,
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
    await moveRun(
      tx,
      runId,
      next === undefined
        ? {
            state: "done",
            position: passed.at(-1)?.position ?? step.position,
            endedAt: sql`now()`,
          }
        : { position: next },
    );
    if (next !== undefined) await enterSteps(tx, orgId, [runId]);
  };

  /** Someone who can no longer do the step holds nothing. */
  const requireHolder = ({ step, userId }: Place) => {
    if (!step.held || step.holder_id !== userId || !step.holder_active) {
      throw new CoreError(WORKFLOW_STEP_ERRORS.notHolder, 403);
    }
  };

  return {
    /** The item's workflow, or null when it has none. */
    async get(itemId: string): Promise<WorkflowRun | null> {
      const userId = await requireReader();
      return ctx.db.tx(async (tx) => {
        const [found] = await tx
          .select({
            itemId: items.id,
            id: workflowRuns.id,
            state: workflowRuns.state,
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
        if (!found) {
          throw new CoreError("error.item.not_found", 404, { itemId });
        }
        const { id, state } = found;
        return id && state ? viewOf(tx, { id, state }, userId) : null;
      });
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
          { state: "waiting", assigneeId: null },
          { action: "released" },
        );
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
      change(itemId, stepId, async ({ tx, homeId, step, write }) => {
        const grants = await workspaceGrants(tx, orgId, homeId);
        if (
          !grants?.all &&
          !grants?.permissions.includes(WORKSPACE_PERMISSIONS.manageMembers)
        ) {
          throw new CoreError(WORKFLOW_STEP_ERRORS.notManager, 403);
        }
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
          { state: "claimed", assigneeId },
          {
            action: "assigned",
            details: {
              userId: assigneeId,
              ...(step.holder_id ? { from: step.holder_id } : {}),
            },
          },
        );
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
        const { tx, runId, step, write } = place;
        const declared = types.find(({ type }) => type === step.type)?.step;
        if (!declared?.outcomes.includes(outcome)) {
          throw new CoreError(WORKFLOW_STEP_ERRORS.outcomeUnknown, 409, {
            outcome,
          });
        }
        // Only core's: a module's step may have an outcome of the same name.
        const move =
          step.type === APPROVE ? APPROVAL_MOVES.get(outcome) : undefined;
        if (move && !note) {
          throw new CoreError(WORKFLOW_STEP_ERRORS.noteRequired, 400, {
            outcome,
          });
        }
        await write(
          { state: "done", outcome, finishedAt: sql`now()` },
          {
            action: "finished",
            details: { outcome, ...(note ? { note } : {}) },
          },
        );
        if (move === "rejected") {
          await moveRun(tx, runId, { state: "rejected", endedAt: sql`now()` });
        } else if (move === "back") {
          if (step.return_to === null) {
            throw new Error("A saved approval names the step it returns to.");
          }
          await goTo(place, step.return_to);
        } else {
          await goTo(place, step.position + 1);
        }
      });
    },
  };
}
