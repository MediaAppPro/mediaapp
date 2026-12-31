// The steps the system does (module contract, section 14; #173): telling the
// module that declares the step type, through the outbox, in the transaction
// that brings the item to the step. The step itself says that it still waits,
// so a module that was off is told from that, and nothing is kept elsewhere.
import { randomUUID } from "node:crypto";
import { type SQL, sql } from "drizzle-orm";
import {
  type Database,
  type Transaction,
  withActorContext,
} from "../db/client.ts";
import { moduleEnabledIn } from "../modules/enabled.ts";
import { databaseNow, writeJobs } from "../modules/outbox.ts";
import type { ModuleRegistry } from "../modules/registry.ts";
import type { SystemStep, SystemStepHandler } from "./steps.ts";

/** Core's job that has a module do a step of the system. */
export const WORKFLOW_STEP_JOB = "core.workflow-step";

/**
 * How many jobs one statement writes: PostgreSQL limits its parameters, and
 * any number of items may wait for a module that was off.
 */
const JOBS_AT_ONCE = 1_000;

/** What the job carries. */
export interface SystemStepJob {
  moduleId: string;
  itemId: string;
  stepId: string;
}

/**
 * Tells the modules of the waiting steps of the system among those `which`
 * chooses, where `o` is the step as the item is at it and `s` the step of the
 * version. An item in the trash is left out: it is told when it comes back.
 *
 * `offset 0` keeps each lookup by its key. Joined freely, PostgreSQL may take
 * the steps for a single row, as its statistics lag behind, and read every
 * item for each of them: turning a module on then ran out of time.
 */
export async function tellModules(
  tx: Transaction,
  orgId: string,
  which: SQL,
): Promise<void> {
  const { rows } = await tx.execute<{
    id: string;
    item_id: string;
    module_id: string;
  }>(
    sql`select o.id, o.item_id, split_part(s.step_type, '/', 1) as module_id
          from core.workflow_run_steps o
          cross join lateral (
            select r.definition_id, r.version from core.workflow_runs r
             where r.org_id = o.org_id and r.id = o.run_id offset 0
          ) r
          cross join lateral (
            select s.step_type, s.performer from core.workflow_steps s
             where s.org_id = o.org_id and s.definition_id = r.definition_id
               and s.version = r.version and s.position = o.position offset 0
          ) s
          cross join lateral (
            select 1 from core.items i
             where i.org_id = o.org_id and i.id = o.item_id
               and i.trashed_at is null offset 0
          ) i
         where o.org_id = ${orgId} and o.finished_at is null
           and o.state = 'waiting' and s.performer is null and ${which}
         order by o.entered_at, o.id`,
  );
  if (rows.length === 0) return;
  const queuedAt = (await databaseNow(tx)).toISOString();
  for (let from = 0; from < rows.length; from += JOBS_AT_ONCE) {
    await writeJobs(
      tx,
      rows.slice(from, from + JOBS_AT_ONCE).map((row) => ({
        id: randomUUID(),
        orgId,
        name: WORKFLOW_STEP_JOB,
        data: {
          moduleId: row.module_id,
          itemId: row.item_id,
          stepId: row.id,
        } satisfies SystemStepJob,
        queuedAt,
        resumed: false,
        progress: null,
      })),
    );
  }
}

/** A step of the system to do now. */
export interface SystemWork {
  run: SystemStepHandler;
  step: SystemStep;
  /** The item's home workspace. */
  workspaceId: string;
}

/**
 * What the job `job` has to do, or undefined when there is nothing: the step
 * is finished or has failed, its module is off, or the item is in the trash.
 * The last two are told again once that is over.
 *
 * The module's row is locked, so an activation that is under way is waited
 * for. Without that, the step could be found off here and yet have come too
 * late for the activation to tell of it.
 */
export async function systemWork(
  db: Database,
  registry: ModuleRegistry,
  orgId: string,
  { moduleId, itemId, stepId }: SystemStepJob,
): Promise<SystemWork | undefined> {
  const found = await withActorContext(
    db,
    orgId,
    "whole-organization",
    async (tx) => {
      if (!(await moduleEnabledIn(tx, orgId, moduleId, { lock: true }))) {
        return undefined;
      }
      const { rows } = await tx.execute<{
        type: string;
        settings: Record<string, unknown>;
        workspace_id: string;
      }>(
        sql`select s.step_type as type, s.settings, i.workspace_id
              from core.workflow_run_steps o
              join core.workflow_runs r
                on r.org_id = o.org_id and r.id = o.run_id
              join core.items i
                on i.org_id = o.org_id and i.id = o.item_id
               and i.trashed_at is null
              join core.workflow_steps s
                on s.org_id = r.org_id and s.definition_id = r.definition_id
               and s.version = r.version and s.position = o.position
             where o.org_id = ${orgId} and o.id = ${stepId}
               and o.finished_at is null and o.state = 'waiting'`,
      );
      return rows[0];
    },
  );
  if (!found) return undefined;
  const declared = registry
    .module(moduleId)
    ?.workflowSteps?.find(({ id }) => `${moduleId}/${id}` === found.type);
  if (declared?.performedBy !== "system") {
    throw new Error(`no installed module does the step "${found.type}"`);
  }
  return {
    run: declared.run,
    step: { itemId, stepId, settings: found.settings },
    workspaceId: found.workspace_id,
  };
}
