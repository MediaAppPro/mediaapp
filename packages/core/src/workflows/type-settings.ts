// How each item type uses its workflow in each workspace, and which
// definition applies to an item (module contract, section 14; #173). The
// managers of a workspace, who hold `workspace.members.manage` there, read
// and set it for their own workspace. The database enforces the same
// (migration 0047).
import {
  WORKFLOW_ERRORS,
  type WorkflowMode,
  type WorkflowTypeSetting,
} from "@mediaapp/shared";
import { type SQL, and, asc, eq, isNull, sql } from "drizzle-orm";
import type { Database, Transaction } from "../db/client.ts";
import {
  itemTypes,
  workflowDefinitions,
  workflowTypeSettings,
} from "../db/schema.ts";
import { CoreError } from "../errors.ts";
import { asWorkspaceUser } from "../workspaces/access.ts";
import { manageableWorkspace, recordAccess } from "../workspaces/manage.ts";

/** The settings in `workspaceId` of the item types that match `which`. */
async function readSettings(
  tx: Transaction,
  orgId: string,
  workspaceId: string,
  which?: SQL,
): Promise<WorkflowTypeSetting[]> {
  const rows = await tx
    .select({
      typeId: itemTypes.id,
      mode: workflowTypeSettings.mode,
      active: workflowDefinitions.active,
    })
    .from(itemTypes)
    .leftJoin(
      workflowTypeSettings,
      and(
        eq(workflowTypeSettings.orgId, itemTypes.orgId),
        eq(workflowTypeSettings.typeId, itemTypes.id),
        eq(workflowTypeSettings.workspaceId, workspaceId),
      ),
    )
    .leftJoin(
      workflowDefinitions,
      and(
        eq(workflowDefinitions.orgId, itemTypes.orgId),
        eq(workflowDefinitions.typeId, itemTypes.id),
        isNull(workflowDefinitions.programmeId),
      ),
    )
    .where(and(eq(itemTypes.orgId, orgId), which))
    .orderBy(
      asc(itemTypes.position),
      asc(itemTypes.createdAt),
      asc(itemTypes.id),
    );
  return rows.map(({ typeId, mode, active }) => ({
    typeId,
    mode: mode ?? "free",
    available: active ?? false,
  }));
}

/** The setting of every item type in the workspace numbered `number`. */
export function listWorkflowSettings(
  db: Database,
  orgId: string,
  actorId: string,
  number: number,
): Promise<WorkflowTypeSetting[]> {
  return asWorkspaceUser(db, orgId, actorId, async (tx) => {
    const { workspace } = await manageableWorkspace(tx, orgId, actorId, number);
    return readSettings(tx, orgId, workspace.id);
  });
}

/**
 * Sets how `typeId` uses its workflow in the workspace numbered `number`.
 * Optional and required need the type's own definition to be on. One turned
 * off at the same moment needs no lock: the setting then stays without
 * effect, as when it is turned off later. A change is recorded in the
 * workspace's access history; setting the same mode again is none.
 */
export function setWorkflowSetting(
  db: Database,
  orgId: string,
  actorId: string,
  number: number,
  { typeId, mode }: { typeId: string; mode: WorkflowMode },
): Promise<WorkflowTypeSetting> {
  return asWorkspaceUser(db, orgId, actorId, async (tx) => {
    const { workspace } = await manageableWorkspace(tx, orgId, actorId, number);
    // One change of a setting at a time, so the history names what each
    // replaced. There is no row to lock while the type is free.
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${`core.workflow_type_settings:${orgId}:${workspace.id}:${typeId}`}, 0))`,
    );
    const [current] = await readSettings(
      tx,
      orgId,
      workspace.id,
      eq(itemTypes.id, typeId),
    );
    if (!current) {
      throw new CoreError("error.item_type.not_found", 404, { id: typeId });
    }
    if (mode === "free") {
      await tx
        .delete(workflowTypeSettings)
        .where(
          and(
            eq(workflowTypeSettings.orgId, orgId),
            eq(workflowTypeSettings.workspaceId, workspace.id),
            eq(workflowTypeSettings.typeId, typeId),
          ),
        );
    } else {
      if (!current.available) {
        throw new CoreError(WORKFLOW_ERRORS.typeOff, 409, { id: typeId });
      }
      await tx
        .insert(workflowTypeSettings)
        .values({
          orgId,
          workspaceId: workspace.id,
          typeId,
          mode,
          updatedBy: actorId,
        })
        .onConflictDoUpdate({
          target: [
            workflowTypeSettings.orgId,
            workflowTypeSettings.workspaceId,
            workflowTypeSettings.typeId,
          ],
          set: { mode, updatedBy: actorId, updatedAt: sql`now()` },
        });
    }
    if (mode !== current.mode) {
      await recordAccess(tx, orgId, actorId, "workspace", workspace.id, {
        action: "workflow.mode_changed",
        typeId,
        from: current.mode,
        to: mode,
      });
    }
    return { ...current, mode };
  });
}

/** What decides an item's workflow. */
export interface WorkflowSubject {
  /** Null for an item without a type, which has no workflow. */
  typeId: string | null;
  programmeId: string | null;
  /** The item's home workspace. */
  workspaceId: string;
}

/** The definition that applies to an item. */
export interface ApplicableWorkflow {
  definitionId: string;
  /** The version a new item starts with. */
  version: number;
  /** False when the person who creates the item chooses. */
  required: boolean;
}

/**
 * The definition that applies to an item, or undefined when it is free. The
 * one for its type in its programme, while on, wins and is always required;
 * otherwise the type's own, while on, with the setting of the item's home
 * workspace. Runs in the caller's transaction, whoever its user is: a
 * member who cannot open workspace 0 creates items there, so
 * `core.workflow_type_mode` reads the setting acting for the whole
 * organization.
 */
export async function workflowFor(
  tx: Transaction,
  orgId: string,
  { typeId, programmeId, workspaceId }: WorkflowSubject,
): Promise<ApplicableWorkflow | undefined> {
  if (typeId === null) return undefined;
  const { rows } = await tx.execute<{
    id: string;
    version: number;
    mode: Exclude<WorkflowMode, "free">;
  }>(
    sql`select d.id, d.current_version as version, s.mode
          from core.workflow_definitions d
          cross join lateral (
            select case when d.programme_id is null
                        then core.workflow_type_mode(${workspaceId}::uuid, d.type_id)
                        else 'required' end as mode
          ) s
         where d.org_id = ${orgId} and d.type_id = ${typeId} and d.active
           and (d.programme_id is null or d.programme_id = ${programmeId}::uuid)
           and s.mode is not null
         order by d.programme_id nulls last
         limit 1`,
  );
  const [row] = rows;
  return (
    row && {
      definitionId: row.id,
      version: row.version,
      required: row.mode === "required",
    }
  );
}
