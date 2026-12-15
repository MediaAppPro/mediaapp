// Workspaces and direct workspace membership (module contract, section 20;
// #105). Every organization has workspace 0, created with it, and the
// starting workspace roles. Routes come later; this is what core itself
// writes, acting for the whole organization.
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

/** The workspace roles every organization starts with, in order. */
export const STARTING_WORKSPACE_ROLES = [
  "manager",
  "contributor",
  "reviewer",
] as const;
export type StartingWorkspaceRole = (typeof STARTING_WORKSPACE_ROLES)[number];

/**
 * Runs `work` in `tx` acting for the whole organization (`app.whole_org`),
 * so `core.workspace_visible()` lets core's own writes see and write every
 * workspace's rows, then puts the setting back as it was. Local to the
 * transaction, like `app.org_id`.
 */
async function asWholeOrganization<T>(
  tx: Transaction,
  work: () => Promise<T>,
): Promise<T> {
  const { rows } = await tx.execute<{ previous: string | null }>(
    sql`select current_setting('app.whole_org', true) as previous`,
  );
  await tx.execute(sql`select set_config('app.whole_org', 'on', true)`);
  const result = await work();
  await tx.execute(
    sql`select set_config('app.whole_org', ${rows[0]?.previous ?? ""}, true)`,
  );
  return result;
}

async function startingRoleId(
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
 * creator to workspace 0 as manager, in `tx`.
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
    const manager = roles.find((role) => role.key === "manager");
    const [main] = await tx
      .insert(workspaces)
      .values({ orgId, key: MAIN_WORKSPACE_KEY, number: 0, position: 0 })
      .returning({ id: workspaces.id });
    if (!manager || !main) throw new Error("Workspace defaults not written.");
    await addWorkspaceMember(
      tx,
      orgId,
      main.id,
      creatorId,
      manager.id,
      creatorId,
    );
  });
}

/**
 * Adds a new member of the organization to its only workspace as
 * contributor, in `tx`. With several open workspaces they join none until
 * someone adds them (#105, section 6).
 */
export async function joinOnlyWorkspace(
  tx: Transaction,
  orgId: string,
  userId: string,
): Promise<void> {
  await asWholeOrganization(tx, async () => {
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
 * Creates a workspace named `name`. Its number is taken from the
 * organization's counter, raised in the same transaction; the row lock on
 * the organization makes concurrent creations wait for each other, so no
 * number is given twice, and a number stays used after its workspace is
 * archived.
 */
export function createWorkspace(
  db: Database,
  orgId: string,
  name: string,
): Promise<CreatedWorkspace> {
  const trimmed = name.trim();
  return withOrgContext(db, orgId, (tx) =>
    asWholeOrganization(tx, async () => {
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
    }),
  );
}
