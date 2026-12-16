// The permissions of workspace roles (module contract, section 20; #105,
// PR 3). Core writes the default grants of each declared workspace-scoped
// permission into the starting roles once per organization; from then on
// the stored grants decide, and only owners, admins and core change them.
// Routes come later.
import { and, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import {
  type Database,
  type Transaction,
  withOrgContext,
} from "../db/client.ts";
import { violatedConstraint } from "../db/errors.ts";
import {
  accessHistory,
  permissionDefaults,
  workspaceRolePermissions,
  workspaceRoles,
} from "../db/schema.ts";
import { CoreError } from "../errors.ts";
import type { PermissionDeclaration } from "../modules/manifest.ts";
import { asWholeOrganization } from "./workspaces.ts";

/** The workspace-scoped declarations among `declarations`. */
function workspaceScoped(
  declarations: readonly PermissionDeclaration[],
): PermissionDeclaration[] {
  return declarations.filter(({ scope }) => scope === "workspace");
}

/**
 * Writes, in `tx`, the default grants of every workspace-scoped permission
 * in `declarations` that the organization has not had yet, and records them
 * in `permission_defaults` and the access history (no actor: no person
 * caused them). A permission whose defaults were written before is skipped,
 * so a grant an owner or admin removed is never added back. Runs acting for
 * the whole organization. Two instances doing this at once write each
 * permission's defaults once: the second waits on the first's
 * `permission_defaults` row and then skips it.
 */
export async function writePermissionDefaults(
  tx: Transaction,
  orgId: string,
  declarations: readonly PermissionDeclaration[],
): Promise<void> {
  const declared = workspaceScoped(declarations);
  if (declared.length === 0) return;
  await asWholeOrganization(tx, async () => {
    const claimed = await tx
      .insert(permissionDefaults)
      .values(declared.map(({ key }) => ({ orgId, permission: key })))
      .onConflictDoNothing()
      .returning({ permission: permissionDefaults.permission });
    if (claimed.length === 0) return;
    const keys = new Set(claimed.map(({ permission }) => permission));
    // The starting roles keep their key when renamed, archived ones
    // included; a role that holds nothing gains nothing by being skipped.
    const roles = await tx
      .select({ id: workspaceRoles.id, key: workspaceRoles.key })
      .from(workspaceRoles)
      .where(
        and(eq(workspaceRoles.orgId, orgId), isNotNull(workspaceRoles.key)),
      );
    const roleIds = new Map(roles.map(({ id, key }) => [key, id]));
    const grants = declared.flatMap(({ key, defaultRoles }) =>
      keys.has(key)
        ? defaultRoles.flatMap((role) => {
            const roleId = roleIds.get(role);
            return roleId ? [{ orgId, roleId, permission: key }] : [];
          })
        : [],
    );
    if (grants.length === 0) return;
    const written = await tx
      .insert(workspaceRolePermissions)
      .values(grants)
      .onConflictDoNothing()
      .returning({
        roleId: workspaceRolePermissions.roleId,
        permission: workspaceRolePermissions.permission,
      });
    await recordGranted(tx, orgId, null, written, { defaults: true });
  });
}

/** One access history row per role that gained permissions. */
async function recordGranted(
  tx: Transaction,
  orgId: string,
  actorId: string | null,
  rows: readonly { roleId: string; permission: string }[],
  extra: Record<string, unknown> = {},
): Promise<void> {
  const byRole = new Map<string, string[]>();
  for (const { roleId, permission } of rows) {
    byRole.set(roleId, [...(byRole.get(roleId) ?? []), permission]);
  }
  if (byRole.size === 0) return;
  await tx.insert(accessHistory).values(
    [...byRole].map(([roleId, granted]) => ({
      orgId,
      actorId,
      subjectType: "workspace_role" as const,
      subjectId: roleId,
      change: { action: "permissions.changed", granted, revoked: [], ...extra },
    })),
  );
}

/**
 * Writes the defaults of the declared workspace-scoped permissions for every
 * organization that lacks some (#105, section 6, step 6). Run at startup,
 * after the migrations, with the permissions of core and of every installed
 * module, enabled or not. Grants of permissions no longer declared are kept
 * (module contract, section 13). Returns how many organizations it wrote to.
 */
export async function applyPermissionDefaults(
  db: Database,
  declarations: readonly PermissionDeclaration[],
): Promise<number> {
  const keys = workspaceScoped(declarations).map(({ key }) => key);
  if (keys.length === 0) return 0;
  // The organizations missing a default. This transaction may read every
  // organization's id and defaults, through the sweep policies.
  const orgs = await db.transaction(async (tx) => {
    await tx.execute(
      sql`select set_config('app.permission_defaults_sweep', 'on', true)`,
    );
    const { rows } = await tx.execute<{ org_id: string }>(
      sql`select o.org_id from core.organization o
          where exists (
            select 1 from unnest(${sql.param(keys)}::text[]) as k(permission)
            where not exists (
              select 1 from core.permission_defaults d
              where d.org_id = o.org_id and d.permission = k.permission))`,
    );
    return rows.map((row) => row.org_id);
  });
  for (const orgId of orgs) {
    await withOrgContext(db, orgId, (tx) =>
      writePermissionDefaults(tx, orgId, declarations),
    );
  }
  return orgs.length;
}

/**
 * Runs `work` in a transaction of the organization as `actorId`, who must
 * be an owner or admin of it (#105, decision 4). The database enforces the
 * same: only a transaction that sees every workspace may write roles and
 * their permissions.
 */
function asRoleAdministrator<T>(
  db: Database,
  orgId: string,
  actorId: string,
  work: (tx: Transaction) => Promise<T>,
): Promise<T> {
  return withOrgContext(db, orgId, async (tx) => {
    await tx.execute(sql`select set_config('app.user_id', ${actorId}, true)`);
    const { rows } = await tx.execute<{ allowed: boolean }>(
      sql`select core.sees_all_workspaces() as allowed`,
    );
    if (!rows[0]?.allowed) throw new CoreError("error.permission.denied", 403);
    return work(tx);
  });
}

/** Locks the role, or refuses with `error.workspace_role.not_found`. */
async function lockRole(
  tx: Transaction,
  orgId: string,
  roleId: string,
): Promise<{ archivedAt: Date | null }> {
  const [role] = await tx
    .select({ archivedAt: workspaceRoles.archivedAt })
    .from(workspaceRoles)
    .where(and(eq(workspaceRoles.orgId, orgId), eq(workspaceRoles.id, roleId)))
    // Not FOR UPDATE: that would block the foreign key checks of a new
    // holder of the role, which take the role's advisory lock first (see
    // migration 0021), and the two would deadlock.
    .for("no key update");
  if (!role) throw new CoreError("error.workspace_role.not_found", 404);
  return role;
}

export interface RolePermissionChanges {
  grant?: readonly string[];
  revoke?: readonly string[];
}

/**
 * Gives a workspace role permissions and takes others away, as `actorId`,
 * an owner or admin, and records what changed in the access history. The
 * caller checks that the keys are declared workspace-scoped permissions.
 * Returns the keys actually granted and revoked.
 */
export function setRolePermissions(
  db: Database,
  orgId: string,
  actorId: string,
  roleId: string,
  { grant = [], revoke = [] }: RolePermissionChanges,
): Promise<{ granted: string[]; revoked: string[] }> {
  return asRoleAdministrator(db, orgId, actorId, async (tx) => {
    await lockRole(tx, orgId, roleId);
    const toGrant = [...new Set(grant)];
    const toRevoke = [...new Set(revoke)].filter(
      (key) => !toGrant.includes(key),
    );
    const granted =
      toGrant.length === 0
        ? []
        : await tx
            .insert(workspaceRolePermissions)
            .values(
              toGrant.map((permission) => ({ orgId, roleId, permission })),
            )
            .onConflictDoNothing()
            .returning({ permission: workspaceRolePermissions.permission });
    const revoked =
      toRevoke.length === 0
        ? []
        : await tx
            .delete(workspaceRolePermissions)
            .where(
              and(
                eq(workspaceRolePermissions.orgId, orgId),
                eq(workspaceRolePermissions.roleId, roleId),
                inArray(workspaceRolePermissions.permission, toRevoke),
              ),
            )
            .returning({ permission: workspaceRolePermissions.permission });
    const change = {
      granted: granted.map(({ permission }) => permission),
      revoked: revoked.map(({ permission }) => permission),
    };
    if (change.granted.length > 0 || change.revoked.length > 0) {
      await tx.insert(accessHistory).values({
        orgId,
        actorId,
        subjectType: "workspace_role",
        subjectId: roleId,
        change: { action: "permissions.changed", ...change },
      });
    }
    return change;
  });
}

/**
 * Archives a workspace role, as `actorId`, an owner or admin, and records it
 * in the access history. Refused with `error.workspace_role.in_use` while
 * anyone holds the role in a workspace, and with
 * `error.workspace_role.required` for the contributor role, which core gives
 * every new member of an organization with one workspace. The database
 * refuses both too. Archiving an archived role changes nothing.
 */
export async function archiveWorkspaceRole(
  db: Database,
  orgId: string,
  actorId: string,
  roleId: string,
): Promise<void> {
  try {
    await asRoleAdministrator(db, orgId, actorId, async (tx) => {
      const role = await lockRole(tx, orgId, roleId);
      if (role.archivedAt) return;
      await tx
        .update(workspaceRoles)
        .set({ archivedAt: sql`now()`, updatedAt: sql`now()` })
        .where(
          and(
            eq(workspaceRoles.orgId, orgId),
            eq(workspaceRoles.id, roleId),
            isNull(workspaceRoles.archivedAt),
          ),
        );
      await tx.insert(accessHistory).values({
        orgId,
        actorId,
        subjectType: "workspace_role",
        subjectId: roleId,
        change: { action: "role.archived" },
      });
    });
  } catch (error) {
    const constraint = violatedConstraint(error);
    if (constraint === "workspace_roles_in_use") {
      throw new CoreError("error.workspace_role.in_use", 409);
    }
    if (constraint === "workspace_roles_contributor_kept") {
      throw new CoreError("error.workspace_role.required", 409);
    }
    throw error;
  }
}
