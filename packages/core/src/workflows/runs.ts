// Running workflows (module contract, section 14; #173): the one a new item
// starts, in the transaction that creates the item, and reaching a step.
// `moves.ts` does the steps.
import { randomUUID } from "node:crypto";
import { WORKFLOW_ERRORS, WORKFLOW_EVENTS } from "@mediaapp/shared";
import { and, eq, sql } from "drizzle-orm";
import type { Transaction } from "../db/client.ts";
import {
  type WORKFLOW_PERFORMERS,
  workflowHistory,
  workflowRunSteps,
  workflowRuns,
} from "../db/schema.ts";
import { CoreError } from "../errors.ts";
import { type WorkflowEvent, emitWorkflowEvents } from "./events.ts";
import { inTeam } from "./holders.ts";
import { tellOfSteps } from "./notify.ts";
import { tellModules } from "./system.ts";
import { type WorkflowSubject, workflowFor } from "./type-settings.ts";

const CREATE = "core/create";
/** The outcome `core/create` reports. */
const CREATED = "created";

/** The run a new item starts. */
export interface NewRun {
  definitionId: string;
  version: number;
  /** Whether a step comes after "create". */
  continues: boolean;
}

/**
 * The run that an item `userId` is about to create starts, or undefined when
 * it starts none: its type is free, or optional and `wanted` is false. The
 * "create" step of the workflow must allow the person; owners and admins are
 * no exception. Otherwise it refuses with
 * `error.workflow.create_not_allowed`. It writes nothing, so it is asked
 * before the item is written.
 */
export async function newRun(
  tx: Transaction,
  orgId: string,
  userId: string,
  subject: WorkflowSubject,
  wanted: boolean,
): Promise<NewRun | undefined> {
  const applies = await workflowFor(tx, orgId, subject);
  if (!applies || !(applies.required || wanted)) return undefined;
  const { definitionId, version } = applies;
  const { rows } = await tx.execute<{
    performer: (typeof WORKFLOW_PERFORMERS)[number] | null;
    in_team: boolean;
    person: string | null;
    continues: boolean;
  }>(
    sql`select s.performer,
               exists (
                 select 1 from core.team_member m
                   join core.team t
                     on t.org_id = m.org_id and t.id = m.team_id
                    and t.archived_at is null
                  where m.org_id = s.org_id and m.team_id = s.team_id
                    and m.user_id = ${userId}
               ) as in_team,
               coalesce((
                 select p.user_id from core.workflow_step_people p
                  where p.org_id = s.org_id
                    and p.definition_id = s.definition_id
                    and p.version = s.version and p.position = s.position
                    and p.programme_id = ${subject.programmeId}::uuid
               ), s.user_id) as person,
               exists (
                 select 1 from core.workflow_steps n
                  where n.org_id = s.org_id
                    and n.definition_id = s.definition_id
                    and n.version = s.version and n.position = 2
               ) as continues
          from core.workflow_steps s
         where s.org_id = ${orgId} and s.definition_id = ${definitionId}
           and s.version = ${version} and s.position = 1`,
  );
  const [step] = rows;
  const allowed =
    step !== undefined &&
    (step.performer === "anyone" ||
      (step.performer === "team" && step.in_team) ||
      (step.performer === "person" && step.person === userId));
  if (!allowed) {
    throw new CoreError(WORKFLOW_ERRORS.createNotAllowed, 403, {
      typeId: subject.typeId,
    });
  }
  return { definitionId, version, continues: step.continues };
}

/**
 * Refuses a change of an item's type or programme, from `before` to `after`,
 * that takes it from no required workflow to a required one while it has
 * none, running or ended: a workflow starts only with a new item, whose
 * "create" step says who may make it. An item that has one keeps it, whatever
 * it becomes. One for which a workflow was required already, being older than
 * the requirement or moved into it, changes freely. Asked only when either
 * changes, with the item locked.
 */
export async function checkChangedSubject(
  tx: Transaction,
  orgId: string,
  itemId: string,
  before: WorkflowSubject,
  after: WorkflowSubject,
): Promise<void> {
  if (!(await workflowFor(tx, orgId, after))?.required) return;
  if ((await workflowFor(tx, orgId, before))?.required) return;
  const [run] = await tx
    .select({ id: workflowRuns.id })
    .from(workflowRuns)
    .where(and(eq(workflowRuns.orgId, orgId), eq(workflowRuns.itemId, itemId)))
    .limit(1);
  if (run) return;
  throw new CoreError(WORKFLOW_ERRORS.newItemRequired, 409, {
    typeId: after.typeId,
  });
}

/**
 * Starts the runs of items that `userId` has just created in `tx`, each in the
 * home workspace `homeId`: "create" is finished by them, and the next step
 * waits. A workflow of "create" alone is done at once.
 */
export async function startRuns(
  tx: Transaction,
  orgId: string,
  userId: string,
  started: readonly { itemId: string; homeId: string; run: NewRun }[],
): Promise<void> {
  if (started.length === 0) return;
  const runs = started.map((one) => ({
    ...one,
    runId: randomUUID(),
    stepId: randomUUID(),
  }));
  const now = sql`now()`;
  await tx.insert(workflowRuns).values(
    runs.map(({ itemId, runId, run }) => ({
      id: runId,
      orgId,
      itemId,
      definitionId: run.definitionId,
      version: run.version,
      state: run.continues ? ("running" as const) : ("done" as const),
      position: run.continues ? 2 : 1,
      endedAt: run.continues ? null : now,
    })),
  );
  await tx.insert(workflowRunSteps).values(
    runs.map(({ itemId, runId, stepId }) => ({
      id: stepId,
      orgId,
      runId,
      itemId,
      position: 1,
      state: "done" as const,
      assigneeId: userId,
      outcome: CREATED,
      finishedAt: now,
    })),
  );
  await emitWorkflowEvents(
    tx,
    orgId,
    userId,
    runs.flatMap(({ itemId, homeId, stepId, run }): WorkflowEvent[] => [
      {
        name: WORKFLOW_EVENTS.stepFinished,
        homeId,
        payload: {
          itemId,
          stepId,
          stepType: CREATE,
          position: 1,
          outcome: CREATED,
        },
      },
      ...(run.continues
        ? []
        : [
            {
              name: WORKFLOW_EVENTS.runEnded,
              homeId,
              payload: { itemId, state: "done" as const },
            },
          ]),
    ]),
  );
  const waiting = runs
    .filter(({ run }) => run.continues)
    .map(({ runId }) => runId);
  await enterSteps(tx, orgId, userId, waiting);
  await tellOfSteps(tx, orgId, userId, waiting);
}

/**
 * Starts the step each of these running runs is at. It waits, unless it is
 * given to someone at once, which is recorded without an actor:
 *
 * - a step that is always one person's, to them, or to the person named for
 *   the item's programme;
 * - any other step the item was at before, to whoever finished it last, or
 *   had it when it failed.
 *
 * Someone who cannot do the step now, having left the organization or the
 * step's team, is not given it. The module of a step the system does is told
 * of it. Modules hear of each step by its event, caused by `actorId`: whoever
 * made the move that led here, or null when no person did.
 */
export async function enterSteps(
  tx: Transaction,
  orgId: string,
  actorId: string | null,
  runIds: readonly string[],
): Promise<void> {
  if (runIds.length === 0) return;
  const { rows } = await tx.execute<{
    id: string;
    run_id: string;
    item_id: string;
    position: number;
    assignee_id: string | null;
    step_type: string;
    home_id: string;
  }>(
    sql`with entered as (
        insert into core.workflow_run_steps
          (org_id, run_id, item_id, position, state, assignee_id)
        select r.org_id, r.id, r.item_id, r.position,
               case when m.user_id is null then 'waiting' else 'claimed' end,
               m.user_id
          from core.workflow_runs r
          join core.items i on i.org_id = r.org_id and i.id = r.item_id
          join core.workflow_steps s
            on s.org_id = r.org_id and s.definition_id = r.definition_id
           and s.version = r.version and s.position = r.position
          left join core.workflow_step_people p
            on p.org_id = s.org_id and p.definition_id = s.definition_id
           and p.version = s.version and p.position = s.position
           and p.programme_id = i.programme_id
          left join lateral (
            select o.assignee_id from core.workflow_run_steps o
             where o.org_id = r.org_id and o.run_id = r.id
               and o.position = r.position and o.state in ('done', 'failed')
             order by o.entered_at desc limit 1
          ) last on true
          left join core.membership m
            on m.org_id = r.org_id
           and m.user_id = case s.performer
                 when 'person' then coalesce(p.user_id, s.user_id)
                 else last.assignee_id
               end
           and (s.team_id is null
                or ${inTeam(orgId, sql`s.team_id`, sql`last.assignee_id`)})
         where r.org_id = ${orgId} and r.id = any(${sql.param(runIds)}::uuid[])
        returning id, org_id, run_id, item_id, position, assignee_id
        )
        select e.id, e.run_id, e.item_id, e.position, e.assignee_id,
               s.step_type, i.workspace_id as home_id
          from entered e
          join core.workflow_runs r on r.org_id = e.org_id and r.id = e.run_id
          join core.items i on i.org_id = e.org_id and i.id = e.item_id
          join core.workflow_steps s
            on s.org_id = r.org_id and s.definition_id = r.definition_id
           and s.version = r.version and s.position = e.position`,
  );
  await emitWorkflowEvents(
    tx,
    orgId,
    actorId,
    rows.map((row) => ({
      name: WORKFLOW_EVENTS.stepReached,
      homeId: row.home_id,
      payload: {
        itemId: row.item_id,
        stepId: row.id,
        stepType: row.step_type,
        position: row.position,
      },
    })),
  );
  const given = rows.flatMap((row) =>
    row.assignee_id === null
      ? []
      : [
          {
            orgId,
            runId: row.run_id,
            itemId: row.item_id,
            position: row.position,
            action: "assigned" as const,
            details: { userId: row.assignee_id },
          },
        ],
  );
  if (given.length > 0) await tx.insert(workflowHistory).values(given);
  if (given.length < rows.length) {
    await tellModules(
      tx,
      orgId,
      sql`o.run_id = any(${sql.param(runIds)}::uuid[])`,
    );
  }
}
