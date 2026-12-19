// Workspaces and direct workspace membership (module contract, section 20;
// #105). Every organization has workspace 0, created with it, and the
// starting workspace roles. This is what core itself writes, acting for the
// whole organization; what owners, admins and managers change through the
// routes is in `manage.ts`.
import {
  STARTING_WORKSPACE_ROLES,
  type StartingWorkspaceRole,
} from "@mediaapp/shared";
import { and, eq, isNull, sql } from "drizzle-orm";
import {
  type Database,
  type Transaction,
  withOrgContext,
} from "../db/client.ts";
import {
  accessHistory,
  organization,
  workspaceMembers,
  workspaceRoles,
  workspaces,
} from "../db/schema.ts";
import { nameKey } from "../items/catalog.ts";

/** Workspace 0's key until it is renamed; the web app translates it. */
export const MAIN_WORKSPACE_KEY = "default";

// Declared once, in shared.
export { STARTING_WORKSPACE_ROLES, type StartingWorkspaceRole };

/**
 * Runs `work` in `tx` acting for the whole organization (`app.whole_org`),
 * so `core.visible_workspaces()` lets core's own writes see and write every
 * workspace's rows, then puts the setting back as it was, also when `work`
 * fails and the caller goes on with the transaction. Local to the
 * transaction, like `app.org_id`.
 */
export async function asWholeOrganization<T>(
  tx: Transaction,
  work: () => Promise<T>,
): Promise<T> {
  const { rows } = await tx.execute<{ previous: string | null }>(
    sql`select current_setting('app.whole_org', true) as previous`,
  );
  await tx.execute(sql`select set_config('app.whole_org', 'on', true)`);
  let failed = false;
  try {
    return await work();
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    const restore = tx.execute(
      sql`select set_config('app.whole_org', ${rows[0]?.previous ?? ""}, true)`,
    );
    // After a failed statement the transaction refuses every query until it
    // rolls back, and the rollback undoes the setting anyway; the original
    // error is the one to report.
    if (failed) await restore.catch(() => undefined);
    else await restore;
  }
}

/**
 * Takes, in `tx`, the organization's lock on which workspaces are open,
 * held until the transaction ends. Archiving a workspace, removing someone
 * from a workspace and a new member joining the only workspace each take it
 * first, so while one workspace is open every member stays in it (#105,
 * section 6): none of them decides on a count another is about to change.
 */
export async function lockOpenWorkspaces(
  tx: Transaction,
  orgId: string,
): Promise<void> {
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${`core.open_workspaces:${orgId}`}, 0))`,
  );
}

export async function startingRoleId(
  tx: Transaction,
  orgId: string,
  key: StartingWorkspaceRole,
): Promise<string> {
  const [row] = await tx
    .select({ id: workspaceRoles.id })
    .from(workspaceRoles)
    .where(and(eq(workspaceRoles.orgId, orgId), eq(workspaceRoles.key, key)));
  if (!row) throw new Error(`Workspace role "${key}" is missing.`);
  return row.id;
}

/**
 * Adds `userId` to a workspace with a role and records it in the access
 * history, in `tx`. Does nothing if they are already a member.
 */
async function addWorkspaceMember(
  tx: Transaction,
  orgId: string,
  workspaceId: string,
  userId: string,
  roleId: string,
  actorId: string | null,
): Promise<void> {
  const added = await tx
    .insert(workspaceMembers)
    .values({ orgId, workspaceId, userId, roleId })
    .onConflictDoNothing()
    .returning({ userId: workspaceMembers.userId });
  if (added.length === 0) return;
  await tx.insert(accessHistory).values({
    orgId,
    actorId,
    subjectType: "workspace",
    subjectId: workspaceId,
    change: { action: "member.added", userId, roleId },
  });
}

/**
 * Gives a new organization workspace 0 and the starting roles, and adds its
 * creator to workspace 0 as contributor, in `tx`. Workspace roles are
 * independent of organization roles: owners and admins hold every workspace
 * permission through their organization role.
 */
export async function insertWorkspaceDefaults(
  tx: Transaction,
  orgId: string,
  creatorId: string,
): Promise<void> {
  await asWholeOrganization(tx, async () => {
    const roles = await tx
      .insert(workspaceRoles)
      .values(
        STARTING_WORKSPACE_ROLES.map((key, position) => ({
          orgId,
          key,
          position,
        })),
      )
      .returning({ id: workspaceRoles.id, key: workspaceRoles.key });
    const contributor = roles.find((role) => role.key === "contributor");
    const [main] = await tx
      .insert(workspaces)
      .values({ orgId, key: MAIN_WORKSPACE_KEY, number: 0, position: 0 })
      .returning({ id: workspaces.id });
    if (!contributor || !main) {
      throw new Error("Workspace defaults not written.");
    }
    await addWorkspaceMember(
      tx,
      orgId,
      main.id,
      creatorId,
      contributor.id,
      creatorId,
    );
  });
}

/** A workspace an invitation names, and the role there (#105). */
export interface InvitedWorkspace {
  workspaceId: string;
  workspaceRoleId: string;
}

/**
 * Whether the organization has more than one open (not archived) workspace,
 * read in `tx` acting for the whole organization, so a member who can open
 * only some of them gets the same answer. Only the answer leaves this
 * function: no count, name or id.
 */
export async function hasSeveralOpenWorkspaces(
  tx: Transaction,
  orgId: string,
): Promise<boolean> {
  return asWholeOrganization(tx, async () => {
    const open = await tx
      .select({ id: workspaces.id })
      .from(workspaces)
      .where(and(eq(workspaces.orgId, orgId), isNull(workspaces.archivedAt)))
      .limit(2);
    return open.length > 1;
  });
}

/**
 * Whether the workspace and the role `invited` names are both still open,
 * read in `tx` acting for the whole organization.
 */
export async function isInvitedWorkspaceOpen(
  tx: Transaction,
  orgId: string,
  invited: InvitedWorkspace,
): Promise<boolean> {
  return asWholeOrganization(tx, async () => {
    const [open] = await tx
      .select({ id: workspaces.id })
      .from(workspaces)
      .innerJoin(
        workspaceRoles,
        and(
          eq(workspaceRoles.orgId, workspaces.orgId),
          eq(workspaceRoles.id, invited.workspaceRoleId),
          isNull(workspaceRoles.archivedAt),
        ),
      )
      .where(
        and(
          eq(workspaces.orgId, orgId),
          eq(workspaces.id, invited.workspaceId),
          isNull(workspaces.archivedAt),
        ),
      );
    return open !== undefined;
  });
}

/**
 * Adds a member who accepted an invitation to a workspace, in `tx` (#105,
 * section 6): to the workspace the invitation names, with its role, while
 * both are still open. Otherwise, as for an invitation that names none: to
 * the organization's only open workspace as contributor, which every member
 * belongs to while it is the only one (archiving down to one adds everyone
 * to it too), and to none while there are several. The access history
 * names `actorId`, who chose the workspace, as the actor.
 */
export async function joinOnAcceptance(
  tx: Transaction,
  orgId: string,
  userId: string,
  invited: InvitedWorkspace | undefined,
  actorId: string | null,
): Promise<void> {
  await asWholeOrganization(tx, async () => {
    await lockOpenWorkspaces(tx, orgId);
    if (invited && (await isInvitedWorkspaceOpen(tx, orgId, invited))) {
      await addWorkspaceMember(
        tx,
        orgId,
        invited.workspaceId,
        userId,
        invited.workspaceRoleId,
        actorId ?? userId,
      );
      return;
    }
    const open = await tx
      .select({ id: workspaces.id })
      .from(workspaces)
      .where(and(eq(workspaces.orgId, orgId), isNull(workspaces.archivedAt)))
      .limit(2);
    const [only] = open;
    if (open.length !== 1 || !only) return;
    const roleId = await startingRoleId(tx, orgId, "contributor");
    await addWorkspaceMember(tx, orgId, only.id, userId, roleId, userId);
  });
}

/**
 * Records, in `tx`, that `userId` leaves every workspace of the
 * organization. Called just before their membership is deleted, which
 * removes the workspace memberships by cascade.
 */
export async function recordWorkspaceDepartures(
  tx: Transaction,
  orgId: string,
  userId: string,
  actorId: string,
): Promise<void> {
  await asWholeOrganization(tx, async () => {
    const rows = await tx
      .select({
        workspaceId: workspaceMembers.workspaceId,
        roleId: workspaceMembers.roleId,
      })
      .from(workspaceMembers)
      .where(
        and(
          eq(workspaceMembers.orgId, orgId),
          eq(workspaceMembers.userId, userId),
        ),
      );
    if (rows.length === 0) return;
    await tx.insert(accessHistory).values(
      rows.map(({ workspaceId, roleId }) => ({
        orgId,
        actorId,
        subjectType: "workspace" as const,
        subjectId: workspaceId,
        change: { action: "member.removed", userId, roleId },
      })),
    );
  });
}

export interface CreatedWorkspace {
  id: string;
  number: number;
}

/**
 * Creates, in `tx`, a workspace named `name`. Its number is taken from the
 * organization's counter, raised in the same transaction; the row lock on
 * the organization makes concurrent creations wait for each other, so no
 * number is given twice, and a number stays used after its workspace is
 * archived. The transaction must see every workspace of the organization.
 */
export async function insertWorkspace(
  tx: Transaction,
  orgId: string,
  name: string,
): Promise<CreatedWorkspace> {
  const trimmed = name.trim();
  const [counter] = await tx
    .update(organization)
    .set({
      nextWorkspaceNumber: sql`${organization.nextWorkspaceNumber} + 1`,
    })
    .where(eq(organization.orgId, orgId))
    .returning({
      number: sql<number>`${organization.nextWorkspaceNumber} - 1`,
    });
  if (!counter) throw new Error(`Organization ${orgId} not found.`);
  const number = Number(counter.number);
  const [row] = await tx
    .insert(workspaces)
    .values({
      orgId,
      name: trimmed,
      nameKey: nameKey(trimmed),
      number,
      position: number,
    })
    .returning({ id: workspaces.id, number: workspaces.number });
  if (!row) throw new Error("Workspace not created.");
  return row;
}

/** Creates a workspace named `name`, acting for the whole organization. */
export function createWorkspace(
  db: Database,
  orgId: string,
  name: string,
): Promise<CreatedWorkspace> {
  return withOrgContext(db, orgId, (tx) =>
    asWholeOrganization(tx, () => insertWorkspace(tx, orgId, name)),
  );
}
