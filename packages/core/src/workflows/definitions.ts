// Workflow definitions: reading them, saving a new version, and turning them
// on and off (module contract, section 14; #173). Only holders of
// `workflows.manage` do any of it. The database enforces the same for
// writing, and that a version never changes (migrations 0045 and 0046).
import {
  WORKFLOW_ERRORS,
  WORKFLOW_PERMISSIONS,
  type Workflow,
  type WorkflowStep,
  type WorkflowStepInput,
  type WorkflowStepTypeInfo,
  type WorkflowSummary,
  stepSettingFields,
} from "@mediaapp/shared";
import { and, asc, eq, sql } from "drizzle-orm";
import type { Transaction } from "../db/client.ts";
import { violatedConstraint } from "../db/errors.ts";
import {
  itemProgrammes,
  itemTypes,
  workflowDefinitions,
  workflowStepPeople,
  workflowSteps,
  workflowVersions,
} from "../db/schema.ts";
import { CoreError } from "../errors.ts";
import type { ModuleContext, ModuleUser } from "../modules/manifest.ts";
import type { AvailableWorkflowStep } from "./catalog.ts";
import { checkWorkflow } from "./check.ts";

type DefinitionRow = typeof workflowDefinitions.$inferSelect;

function toSummary(row: DefinitionRow): WorkflowSummary {
  return {
    id: row.id,
    typeId: row.typeId,
    programmeId: row.programmeId,
    version: row.currentVersion,
    active: row.active,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

type StepRow = typeof workflowSteps.$inferSelect;

function performerOf(
  { performer, teamId, userId }: StepRow,
  exceptions: { programmeId: string; userId: string }[],
): WorkflowStep["performer"] {
  // The table's checks keep the team and the person where they belong.
  switch (performer) {
    case null:
      return null;
    case "anyone":
      return { kind: "anyone" };
    case "team":
    case "assigned":
      return { kind: performer, teamId: teamId as string };
    case "person":
      return { kind: "person", userId: userId as string, exceptions };
  }
}

/** The steps of the definition's current version, in order. */
async function stepsOf(
  tx: Transaction,
  { orgId, id, currentVersion }: DefinitionRow,
): Promise<WorkflowStep[]> {
  const rows = await tx
    .select()
    .from(workflowSteps)
    .where(
      and(
        eq(workflowSteps.orgId, orgId),
        eq(workflowSteps.definitionId, id),
        eq(workflowSteps.version, currentVersion),
      ),
    )
    .orderBy(asc(workflowSteps.position));
  const people = await tx
    .select()
    .from(workflowStepPeople)
    .where(
      and(
        eq(workflowStepPeople.orgId, orgId),
        eq(workflowStepPeople.definitionId, id),
        eq(workflowStepPeople.version, currentVersion),
      ),
    )
    .orderBy(asc(workflowStepPeople.programmeId));
  return rows.map((row) => ({
    name: row.name,
    type: row.stepType,
    settings: row.settings,
    performer: performerOf(
      row,
      people
        .filter(({ position }) => position === row.position)
        .map(({ programmeId, userId }) => ({ programmeId, userId })),
    ),
    returnTo: row.returnTo,
  }));
}

/** Writes a version with its steps, in the transaction that saves it. */
async function writeVersion(
  tx: Transaction,
  orgId: string,
  actorId: string,
  definitionId: string,
  version: number,
  steps: readonly WorkflowStep[],
): Promise<void> {
  const ofVersion = { orgId, definitionId, version };
  await tx
    .insert(workflowVersions)
    .values({ ...ofVersion, createdBy: actorId });
  await tx.insert(workflowSteps).values(
    steps.map(({ name, type, settings, performer, returnTo }, index) => ({
      ...ofVersion,
      position: index + 1,
      name,
      stepType: type,
      settings,
      performer: performer?.kind ?? null,
      teamId: performer && "teamId" in performer ? performer.teamId : null,
      userId: performer?.kind === "person" ? performer.userId : null,
      returnTo,
    })),
  );
  const people = steps.flatMap(({ performer }, index) =>
    performer?.kind === "person"
      ? performer.exceptions.map((exception) => ({
          ...ofVersion,
          position: index + 1,
          ...exception,
        }))
      : [],
  );
  if (people.length > 0) await tx.insert(workflowStepPeople).values(people);
}

/**
 * The workflow definitions of the organization of `ctx`, for its user.
 * `available` gives the step types the organization can use now; it is
 * asked before a transaction opens.
 */
export function workflowDefinitionsOf(
  ctx: ModuleContext,
  available: () => Promise<AvailableWorkflowStep[]>,
) {
  const orgId = ctx.org.id;

  const requireManager = async (): Promise<ModuleUser> => {
    if (!ctx.user || !(await ctx.can(WORKFLOW_PERMISSIONS.manage))) {
      throw new CoreError("error.permission.denied", 403);
    }
    return ctx.user;
  };

  /**
   * A transaction that writes. The role was read before it, so it asks the
   * database again: someone who is no longer an owner or admin is refused
   * here, and not by a policy half way.
   */
  const asManager = <T>(work: (tx: Transaction) => Promise<T>): Promise<T> =>
    ctx.db.tx(async (tx) => {
      const { rows } = await tx.execute<{ allowed: boolean }>(
        sql`select core.sees_all_workspaces() as allowed`,
      );
      if (!rows[0]?.allowed)
        throw new CoreError("error.permission.denied", 403);
      return work(tx);
    });

  const definition = async (
    tx: Transaction,
    id: string,
    forUpdate = false,
  ): Promise<DefinitionRow> => {
    const query = tx
      .select()
      .from(workflowDefinitions)
      .where(
        and(
          eq(workflowDefinitions.orgId, orgId),
          eq(workflowDefinitions.id, id),
        ),
      );
    const [row] = await (forUpdate ? query.for("update") : query);
    if (!row) throw new CoreError(WORKFLOW_ERRORS.notFound, 404, { id });
    return row;
  };

  /** The steps as they are saved, or `error.workflow.incomplete`. */
  const complete = async (
    tx: Transaction,
    types: readonly AvailableWorkflowStep[],
    steps: readonly WorkflowStepInput[],
  ): Promise<WorkflowStep[]> => {
    const checked = await checkWorkflow(tx, orgId, types, steps);
    if ("problems" in checked) {
      throw new CoreError(WORKFLOW_ERRORS.incomplete, 409, {
        problems: checked.problems,
      });
    }
    return checked.steps;
  };

  const change = async (
    tx: Transaction,
    id: string,
    values: { currentVersion: number } | { active: boolean },
  ): Promise<DefinitionRow> => {
    const [row] = await tx
      .update(workflowDefinitions)
      .set({ ...values, updatedAt: sql`now()` })
      .where(
        and(
          eq(workflowDefinitions.orgId, orgId),
          eq(workflowDefinitions.id, id),
        ),
      )
      .returning();
    return row as DefinitionRow;
  };

  return {
    /** Every definition, oldest first. */
    async list(): Promise<WorkflowSummary[]> {
      await requireManager();
      const rows = await ctx.db.tx((tx) =>
        tx
          .select()
          .from(workflowDefinitions)
          .where(eq(workflowDefinitions.orgId, orgId))
          .orderBy(
            asc(workflowDefinitions.createdAt),
            asc(workflowDefinitions.id),
          ),
      );
      return rows.map(toSummary);
    },

    /** The step types a definition can use now. */
    async stepTypes(): Promise<WorkflowStepTypeInfo[]> {
      await requireManager();
      return (await available()).map(({ type, moduleId, step }) => ({
        type,
        moduleId,
        name: step.name,
        performedBy: step.performedBy,
        settings: stepSettingFields(step.settings),
      }));
    },

    async get(id: string): Promise<Workflow> {
      await requireManager();
      return ctx.db.tx(async (tx) => {
        const row = await definition(tx, id);
        return { ...toSummary(row), steps: await stepsOf(tx, row) };
      });
    },

    /** Saves the first version of a definition, which starts turned off. */
    async create(input: {
      typeId: string;
      programmeId?: string | null | undefined;
      steps: readonly WorkflowStepInput[];
    }): Promise<Workflow> {
      const { id: actorId } = await requireManager();
      const { typeId, programmeId = null } = input;
      const types = await available();
      try {
        return await asManager(async (tx) => {
          const [type] = await tx
            .select({ id: itemTypes.id })
            .from(itemTypes)
            .where(and(eq(itemTypes.orgId, orgId), eq(itemTypes.id, typeId)));
          if (!type) {
            throw new CoreError("error.item_type.not_found", 404, {
              id: typeId,
            });
          }
          if (programmeId) {
            const [programme] = await tx
              .select({ id: itemProgrammes.id })
              .from(itemProgrammes)
              .where(
                and(
                  eq(itemProgrammes.orgId, orgId),
                  eq(itemProgrammes.id, programmeId),
                ),
              );
            if (!programme) {
              throw new CoreError("error.programme.not_found", 404, {
                id: programmeId,
              });
            }
          }
          const steps = await complete(tx, types, input.steps);
          const [created] = await tx
            .insert(workflowDefinitions)
            .values({ orgId, typeId, programmeId, createdBy: actorId })
            .returning();
          const row = created as DefinitionRow;
          await writeVersion(
            tx,
            orgId,
            actorId,
            row.id,
            row.currentVersion,
            steps,
          );
          return { ...toSummary(row), steps };
        });
      } catch (error) {
        if (
          violatedConstraint(error) === "workflow_definitions_subject_unique"
        ) {
          throw new CoreError(WORKFLOW_ERRORS.exists, 409);
        }
        throw error;
      }
    },

    /**
     * Saves the next version. The earlier ones stay as they were; while the
     * definition is on, new items use the new one at once.
     */
    async save(
      id: string,
      input: readonly WorkflowStepInput[],
    ): Promise<Workflow> {
      const { id: actorId } = await requireManager();
      const types = await available();
      return asManager(async (tx) => {
        // Locked, so two saves at once take two numbers.
        const row = await definition(tx, id, true);
        const steps = await complete(tx, types, input);
        const currentVersion = row.currentVersion + 1;
        await writeVersion(tx, orgId, actorId, id, currentVersion, steps);
        const saved = await change(tx, id, { currentVersion });
        return { ...toSummary(saved), steps };
      });
    },

    /**
     * Turns the definition on or off. What was complete when it was saved
     * may not be now (a module turned off, a team archived, a person who
     * left), so turning it on checks it again.
     */
    async setActive(id: string, active: boolean): Promise<Workflow> {
      await requireManager();
      const types = active ? await available() : [];
      return asManager(async (tx) => {
        const row = await definition(tx, id, true);
        const steps = await stepsOf(tx, row);
        if (active) await complete(tx, types, steps);
        const changed =
          row.active === active ? row : await change(tx, id, { active });
        return { ...toSummary(changed), steps };
      });
    },
  };
}
