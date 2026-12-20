// The permissions of workspace roles (module contract, section 20; #105,
// PR 3). Core writes the default grants of each declared workspace-scoped
// permission into the starting roles once per organization; from then on
// the stored grants decide, and only owners, admins and core change them.
import type { RoleTeamHolding, WorkspaceRole } from "@mediaapp/shared";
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
import { nameKey } from "../items/catalog.ts";
import type { PermissionDeclaration } from "../modules/manifest.ts";
import { asAccessAdministrator } from "./access.ts";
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

/** Locks the role, or refuses with `error.workspace_role.not_found`. */
async function lockRole(
  tx: Transaction,
  orgId: string,
  roleId: string,
): Promise<{ archivedAt: Date | null; name: string | null }> {
  const [role] = await tx
    .select({
      archivedAt: workspaceRoles.archivedAt,
      name: workspaceRoles.name,
    })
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
  return asAccessAdministrator(db, orgId, actorId, async (tx) => {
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

/** Turns the database's refusals of a role change into codes. */
function roleError(error: unknown): unknown {
  const constraint = violatedConstraint(error);
  if (constraint === "workspace_roles_in_use") {
    return new CoreError("error.workspace_role.in_use", 409);
  }
  if (constraint === "workspace_roles_contributor_kept") {
    return new CoreError("error.workspace_role.required", 409);
  }
  if (constraint === "workspace_roles_name_unique") {
    return new CoreError("error.workspace_role.name_taken", 409);
  }
  return error;
}

/**
 * The roles of the organization, or only `roleId`, with their permissions,
 * how many people hold each, directly or through an active team, and the
 * teams that hold it and where (#103, decision 12), in one query. Read by an owner or admin,
 * who sees every workspace's members, archived workspaces too.
 */
async function readRoles(
  tx: Transaction,
  orgId: string,
  roleId?: string,
): Promise<WorkspaceRole[]> {
  const { rows } = await tx.execute<{
    id: string;
    key: string | null;
    name: string | null;
    position: number;
    archived: boolean;
    permissions: string[];
    holders: number;
    teamHolders: RoleTeamHolding[];
  }>(
    sql`select r.id, r.key, r.name, r.position, r.archived_at is not null as archived,
               coalesce(array(
                 select p.permission from core.workspace_role_permissions p
                  where p.org_id = r.org_id and p.role_id = r.id
                  order by p.permission
               ), '{}') as permissions,
               (select count(*) from (
                  select m.user_id from core.workspace_members m
                   where m.org_id = r.org_id and m.role_id = r.id
                  union
                  select tm.user_id from core.team_workspace tw
                    join core.team t
                      on t.org_id = tw.org_id and t.id = tw.team_id
                     and t.archived_at is null
                    join core.team_member tm
                      on tm.org_id = tw.org_id and tm.team_id = tw.team_id
                   where tw.org_id = r.org_id and tw.role_id = r.id
                ) people)::int as holders,
               coalesce((
                 select json_agg(json_build_object(
                          'teamId', t.id,
                          'team', t.name,
                          'teamArchived', t.archived_at is not null,
                          'workspaceId', w.id,
                          'workspaceNumber', w.number,
                          'workspaceArchived', w.archived_at is not null
                        ) order by lower(t.name), t.id, w.number)
                   from core.team_workspace tw
                   join core.team t on t.org_id = tw.org_id and t.id = tw.team_id
                   join core.workspaces w on w.org_id = tw.org_id and w.id = tw.workspace_id
                  where tw.org_id = r.org_id and tw.role_id = r.id
               ), '[]'::json) as "teamHolders"
          from core.workspace_roles r
         where r.org_id = ${orgId}
           ${roleId === undefined ? sql`` : sql`and r.id = ${roleId}`}
         order by r.position, r.created_at, r.id`,
  );
  return rows.map((row) => ({
    ...row,
    position: Number(row.position),
    holders: Number(row.holders),
  }));
}

/**
 * Every workspace role of the organization, archived ones too, with the
 * permissions each holds, for `actorId`, an owner or admin.
 */
export function listWorkspaceRoles(
  db: Database,
  orgId: string,
  actorId: string,
): Promise<WorkspaceRole[]> {
  return asAccessAdministrator(db, orgId, actorId, (tx) =>
    readRoles(tx, orgId),
  );
}

/**
 * One workspace role with its permissions, for `actorId`, an owner or admin;
 * refused with `error.workspace_role.not_found` when the organization has
 * no such role.
 */
export function readWorkspaceRole(
  db: Database,
  orgId: string,
  actorId: string,
  roleId: string,
): Promise<WorkspaceRole> {
  return asAccessAdministrator(db, orgId, actorId, async (tx) => {
    const [role] = await readRoles(tx, orgId, roleId);
    if (!role) throw new CoreError("error.workspace_role.not_found", 404);
    return role;
  });
}

/**
 * Adds a workspace role named `name`, as `actorId`, an owner or admin. With
 * `copyFrom` it starts with that role's permissions (#105: a new role
 * starts as a copy of an existing one). Recorded in the access history.
 */
export async function createWorkspaceRole(
  db: Database,
  orgId: string,
  actorId: string,
  { name, copyFrom }: { name: string; copyFrom?: string | undefined },
): Promise<WorkspaceRole> {
  const trimmed = name.trim();
  try {
    return await asAccessAdministrator(db, orgId, actorId, async (tx) => {
      if (copyFrom !== undefined) await lockRole(tx, orgId, copyFrom);
      const [last] = await tx
        .select({
          position: sql<number | null>`max(${workspaceRoles.position})`,
        })
        .from(workspaceRoles)
        .where(eq(workspaceRoles.orgId, orgId));
      const [role] = await tx
        .insert(workspaceRoles)
        .values({
          orgId,
          name: trimmed,
          nameKey: nameKey(trimmed),
          position: Number(last?.position ?? -1) + 1,
        })
        .returning({ id: workspaceRoles.id });
      if (!role) throw new Error("Workspace role not created.");
      const copied =
        copyFrom === undefined
          ? []
          : (
              await tx.execute<{ permission: string }>(
                sql`insert into core.workspace_role_permissions (org_id, role_id, permission)
                    select p.org_id, ${role.id}, p.permission
                      from core.workspace_role_permissions p
                     where p.org_id = ${orgId} and p.role_id = ${copyFrom}
                    returning permission`,
              )
            ).rows;
      await tx.insert(accessHistory).values({
        orgId,
        actorId,
        subjectType: "workspace_role",
        subjectId: role.id,
        change: {
          action: "role.created",
          name: trimmed,
          copiedFrom: copyFrom ?? null,
          permissions: copied.map(({ permission }) => permission).sort(),
        },
      });
      const [view] = await readRoles(tx, orgId, role.id);
      if (!view) throw new Error("Workspace role not created.");
      return view;
    });
  } catch (error) {
    throw roleError(error);
  }
}

export interface WorkspaceRoleChange {
  name?: string | undefined;
  archived?: boolean | undefined;
}

/**
 * Renames, archives or restores a workspace role, as `actorId`, an owner or
 * admin, and records each change in the access history. A starting role
 * that is renamed keeps its key and shows its new name. Archiving is
 * refused with `error.workspace_role.in_use` while anyone holds the role in
 * a workspace, and with `error.workspace_role.required` for the contributor
 * role, which core gives every new member of an organization with one
 * workspace; the database refuses both too. A change to what the role
 * already is changes nothing.
 */
export async function updateWorkspaceRole(
  db: Database,
  orgId: string,
  actorId: string,
  roleId: string,
  change: WorkspaceRoleChange,
): Promise<WorkspaceRole> {
  try {
    return await asAccessAdministrator(db, orgId, actorId, async (tx) => {
      const role = await lockRole(tx, orgId, roleId);
      const ofRole = and(
        eq(workspaceRoles.orgId, orgId),
        eq(workspaceRoles.id, roleId),
      );
      const record = (detail: { action: string } & Record<string, unknown>) =>
        tx.insert(accessHistory).values({
          orgId,
          actorId,
          subjectType: "workspace_role",
          subjectId: roleId,
          change: detail,
        });
      const name = change.name?.trim();
      if (name !== undefined && name !== role.name) {
        await tx
          .update(workspaceRoles)
          .set({ name, nameKey: nameKey(name), updatedAt: sql`now()` })
          .where(ofRole);
        await record({ action: "role.renamed", from: role.name, to: name });
      }
      if (change.archived === true && !role.archivedAt) {
        await refuseHeldRole(tx, orgId, roleId);
        await tx
          .update(workspaceRoles)
          .set({ archivedAt: sql`now()`, updatedAt: sql`now()` })
          .where(and(ofRole, isNull(workspaceRoles.archivedAt)));
        await record({ action: "role.archived" });
      }
      if (change.archived === false && role.archivedAt) {
        await tx
          .update(workspaceRoles)
          .set({ archivedAt: null, updatedAt: sql`now()` })
          .where(ofRole);
        await record({ action: "role.restored" });
      }
      const [view] = await readRoles(tx, orgId, roleId);
      if (!view) throw new CoreError("error.workspace_role.not_found", 404);
      return view;
    });
  } catch (error) {
    throw roleError(error);
  }
}

/**
 * Refuses to archive the role `roleId` while anyone holds it directly or
 * any team holds it in any workspace (#103, decision 12), with
 * `error.workspace_role.in_use` and, in its parameters, how many people
 * hold it and which teams hold it where, so the page can say why when
 * nobody seems to. It takes the role's lock first, the one new holders and
 * the database's own check take, so nobody becomes a holder in between;
 * the database refuses the same.
 */
async function refuseHeldRole(
  tx: Transaction,
  orgId: string,
  roleId: string,
): Promise<void> {
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${`core.workspace_role:${roleId}`}, 0))`,
  );
  const { rows } = await tx.execute<{ direct: boolean }>(
    sql`select exists (select 1 from core.workspace_members m
                        where m.org_id = ${orgId} and m.role_id = ${roleId}) as direct`,
  );
  const [view] = await readRoles(tx, orgId, roleId);
  // The contributor role is never archived: the database says so with its
  // own code.
  if (!view || view.key === "contributor") return;
  if (rows[0]?.direct || view.teamHolders.length > 0) {
    throw new CoreError("error.workspace_role.in_use", 409, {
      holders: view.holders,
      teams: view.teamHolders,
    });
  }
}

/** Archives a workspace role, as `updateWorkspaceRole` does. */
export async function archiveWorkspaceRole(
  db: Database,
  orgId: string,
  actorId: string,
  roleId: string,
): Promise<void> {
  await updateWorkspaceRole(db, orgId, actorId, roleId, { archived: true });
}
